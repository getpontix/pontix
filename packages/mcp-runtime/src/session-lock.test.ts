import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionLocks, kernelBootId, processStartTime } from "./session-lock.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-session-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Two "processes" sharing one directory, with a set of pids that count as running. */
function processes(running: Set<number>, extra: Partial<Parameters<typeof createSessionLocks>[0]> = {}) {
  const alive = (pid: number): boolean => running.has(pid);
  return {
    a: createSessionLocks({ dir, pid: 1001, alive, bootId: async () => BOOT, startTime: async () => undefined, ...extra }),
    b: createSessionLocks({ dir, pid: 1002, alive, bootId: async () => BOOT, startTime: async () => undefined, ...extra }),
  };
}

const BOOT = "boot-1";

describe("session lock", () => {
  it("is taken by one process and reported to the other with the holder's pid", async () => {
    const { a, b } = processes(new Set([1001, 1002]));

    const first = await a.tryAcquire("probe");
    const second = await b.tryAcquire("probe");

    expect(first.acquired).toBe(true);
    expect(second).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("is free again after the holder releases it", async () => {
    const { a, b } = processes(new Set([1001, 1002]));
    const first = await a.tryAcquire("probe");
    if (!first.acquired) throw new Error("expected the lock");

    await first.release();

    expect((await b.tryAcquire("probe")).acquired).toBe(true);
  });

  it("keeps one lock per key", async () => {
    const { a, b } = processes(new Set([1001, 1002]));
    await a.tryAcquire("probe");

    expect((await b.tryAcquire("probe@work")).acquired).toBe(true);
  });

  it("lets only the owner release: a stale handle cannot free somebody else's lock", async () => {
    const running = new Set([1001, 1002]);
    const { a, b } = processes(running);
    const old = await a.tryAcquire("probe");
    if (!old.acquired) throw new Error("expected the lock");
    // A crashed 1001 leaves its lock behind; 1002 takes over.
    running.delete(1001);
    const taken = await b.tryAcquire("probe");
    expect(taken.acquired).toBe(true);

    await old.release();

    // Still held by 1002, not removed by the handle that no longer owns it.
    running.add(1001);
    expect(await a.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1002 });
  });

  it("breaks a lock whose pid is dead", async () => {
    const running = new Set([1002]);
    const { b } = processes(running);
    writeFileSync(join(dir, "probe.lock"), "1001:deadbeef");

    const taken = await b.tryAcquire("probe");

    expect(taken.acquired).toBe(true);
    expect(readFileSync(join(dir, "probe.lock"), "utf8").startsWith("1002:")).toBe(true);
  });

  it("respects a lock whose pid is running, however old the file is", async () => {
    const { b } = processes(new Set([1001, 1002]));
    writeFileSync(join(dir, "probe.lock"), "1001:deadbeef");
    const longAgo = new Date(Date.now() - 30 * 24 * 3600_000);
    utimesSync(join(dir, "probe.lock"), longAgo, longAgo);

    expect(await b.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("lets exactly one of several processes break the same dead lock", async () => {
    const running = new Set([2001, 2002, 2003, 2004]);
    const alive = (pid: number): boolean => running.has(pid);
    writeFileSync(join(dir, "probe.lock"), "1001:deadbeef");

    const results = await Promise.all(
      [2001, 2002, 2003, 2004].map((pid) => createSessionLocks({ dir, pid, alive, bootId: async () => BOOT, startTime: async () => undefined }).tryAcquire("probe")),
    );

    expect(results.filter((result) => result.acquired)).toHaveLength(1);
    // And what remains is that winner's lock, with nothing half-written beside it.
    expect(readdirSync(dir)).toEqual(["probe.lock"]);
  });

  it("records the boot time and the holder's start time beside the pid", async () => {
    const { a } = processes(new Set([1001]), { startTime: async () => "Mon Nov 24 10:00:00 2026" });
    await a.tryAcquire("probe");

    const [pid, nonce, boot, ...start] = readFileSync(join(dir, "probe.lock"), "utf8").split(":");
    expect([pid, boot, start.join(":")]).toEqual(["1001", BOOT, "Mon Nov 24 10:00:00 2026"]);
    expect(nonce).toMatch(/^[0-9a-f]{16}$/);
  });

  it("breaks a lock written before a reboot, even if its pid is running again", async () => {
    // After a reboot some unrelated process may well have the old holder's pid.
    const { b } = processes(new Set([1001, 1002]));
    writeFileSync(join(dir, "probe.lock"), `1001:deadbeef:boot-0:`);

    expect((await b.tryAcquire("probe")).acquired).toBe(true);
  });

  it("skips the reboot check when the kernel gives no boot identity", async () => {
    const { b } = processes(new Set([1001, 1002]), { bootId: async () => undefined });
    writeFileSync(join(dir, "probe.lock"), `1001:deadbeef:boot-0:`);

    expect(await b.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("never judges its own live lock stale, whatever the boot identity says", async () => {
    let boot = "boot-1";
    const { a } = processes(new Set([1001]), { bootId: async () => boot });
    await a.tryAcquire("probe");
    boot = "boot-2"; // as if the identity read differently later

    expect(await a.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("judges an own-pid lock with a foreign nonce stale before it looks at the boot", async () => {
    let asked = false;
    const { a } = processes(new Set([1001]), { bootId: async () => ((asked = true), BOOT) });
    writeFileSync(join(dir, "probe.lock"), `1001:feedface:${BOOT}:`);

    expect((await a.tryAcquire("probe")).acquired).toBe(true);
    // Asked once, to write the new lock's content; never to judge the old one.
    expect(asked).toBe(true);
  });

  it("breaks a lock that names this process's own pid but a nonce it does not hold", async () => {
    // The process restarted and was given the same pid: the lock is its past self's.
    const { a } = processes(new Set([1001]));
    writeFileSync(join(dir, "probe.lock"), `1001:feedface:${BOOT}:`);

    expect((await a.tryAcquire("probe")).acquired).toBe(true);
  });

  it("respects a lock this very process holds, and says it is its own", async () => {
    const { a } = processes(new Set([1001]));
    await a.tryAcquire("probe");

    expect(await a.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("breaks a lock whose pid is running but started at a different time", async () => {
    const { b } = processes(new Set([1001, 1002]), { startTime: async (pid) => (pid === 1001 ? "now" : undefined) });
    writeFileSync(join(dir, "probe.lock"), `1001:deadbeef:${BOOT}:then`);

    expect((await b.tryAcquire("probe")).acquired).toBe(true);
  });

  it("respects a live holder whose start time matches", async () => {
    const { b } = processes(new Set([1001, 1002]), { startTime: async () => "then" });
    writeFileSync(join(dir, "probe.lock"), `1001:deadbeef:${BOOT}:then`);

    expect(await b.tryAcquire("probe")).toEqual({ acquired: false, reason: "held", heldBy: 1001 });
  });

  it("does not trust a start time it cannot read", async () => {
    // No `ps`: the check is skipped, and a running pid is respected.
    const { b } = processes(new Set([1001, 1002]), { startTime: async () => undefined });
    writeFileSync(join(dir, "probe.lock"), `1001:deadbeef:${BOOT}:then`);

    expect((await b.tryAcquire("probe")).acquired).toBe(false);
  });

  it("reports a lock being broken by somebody else as contended, naming no pid", async () => {
    const { b } = processes(new Set([1002]));
    writeFileSync(join(dir, "probe.lock"), "1001:deadbeef");
    // Another process is mid-break: the break file exists and is fresh.
    writeFileSync(join(dir, "probe.lock.break"), "1003:abcd");

    expect(await b.tryAcquire("probe")).toEqual({ acquired: false, reason: "contended" });
  });

  it("lets a stale handle release without touching a newer owner's exit cleanup", async () => {
    const running = new Set([1001, 1002]);
    const { a } = processes(running);
    const old = await a.tryAcquire("probe");
    if (!old.acquired) throw new Error("expected the lock");
    // Same process takes it again after the first lock was removed behind its back.
    rmSync(join(dir, "probe.lock"));
    const newer = await a.tryAcquire("probe");
    if (!newer.acquired) throw new Error("expected the lock");

    await old.release();

    // The newer lock is intact, and still owned: only its own release removes it.
    expect(readdirSync(dir)).toEqual(["probe.lock"]);
    await newer.release();
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the real probes", () => {
  it("reads one start time for this process, twice over, and none for a pid that does not exist", async () => {
    const first = await processStartTime(process.pid);
    const second = await processStartTime(process.pid);

    // `ps` is absent on some platforms; where it is there, it must be stable.
    if (first !== undefined) expect(second).toBe(first);
    expect(await processStartTime(2 ** 22 + 12345)).toBeUndefined();
  });

  it("reads the same boot identity every time", async () => {
    const first = await kernelBootId();
    expect(await kernelBootId()).toBe(first);
    if (process.platform === "darwin" || process.platform === "linux") expect(first).toBeTruthy();
  });

  it("does not judge a lock it has just written stale", async () => {
    const real = createSessionLocks({ dir });
    const held = await real.tryAcquire("probe");
    expect(held.acquired).toBe(true);

    // Another handle of the same process, using every real probe.
    expect(await createSessionLocks({ dir }).tryAcquire("probe")).toEqual({
      acquired: false,
      reason: "held",
      heldBy: process.pid,
    });
    if (held.acquired) await held.release();
  });

  it("respects a lock written by another live process, reading its real start time", async () => {
    const start = await processStartTime(process.ppid);
    const boot = await kernelBootId();
    writeFileSync(join(dir, "probe.lock"), `${process.ppid}:cafe:${boot ?? ""}:${start ?? ""}`);

    const result = await createSessionLocks({ dir }).tryAcquire("probe");

    expect(result).toEqual({ acquired: false, reason: "held", heldBy: process.ppid });
  });
});
