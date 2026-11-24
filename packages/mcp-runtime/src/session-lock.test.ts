import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionLocks } from "./session-lock.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-session-lock-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Two "processes" sharing one directory, with a set of pids that count as running. */
function processes(running: Set<number>) {
  const alive = (pid: number): boolean => running.has(pid);
  return {
    a: createSessionLocks({ dir, pid: 1001, alive }),
    b: createSessionLocks({ dir, pid: 1002, alive }),
  };
}

describe("session lock", () => {
  it("is taken by one process and reported to the other with the holder's pid", async () => {
    const { a, b } = processes(new Set([1001, 1002]));

    const first = await a.tryAcquire("probe");
    const second = await b.tryAcquire("probe");

    expect(first.acquired).toBe(true);
    expect(second).toEqual({ acquired: false, heldBy: 1001 });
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
    expect(await a.tryAcquire("probe")).toEqual({ acquired: false, heldBy: 1002 });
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

    expect(await b.tryAcquire("probe")).toEqual({ acquired: false, heldBy: 1001 });
  });

  it("lets exactly one of several processes break the same dead lock", async () => {
    const running = new Set([2001, 2002, 2003, 2004]);
    const alive = (pid: number): boolean => running.has(pid);
    writeFileSync(join(dir, "probe.lock"), "1001:deadbeef");

    const results = await Promise.all(
      [2001, 2002, 2003, 2004].map((pid) => createSessionLocks({ dir, pid, alive }).tryAcquire("probe")),
    );

    expect(results.filter((result) => result.acquired)).toHaveLength(1);
    // And what remains is that winner's lock, with nothing half-written beside it.
    expect(readdirSync(dir)).toEqual(["probe.lock"]);
  });
});
