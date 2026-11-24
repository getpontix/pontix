import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RateLimiter,
  createLogger,
  defineAdapter,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
} from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModuleAccounts } from "./module-accounts.js";
import { createSessionLocks } from "./session-lock.js";

/**
 * A connector that allows one live session per account, served by two "Pontix
 * processes" that share a lock directory. The processes are two `ModuleAccounts`
 * with their own pids; whether a pid is running is a set the test edits.
 */
const logger = createLogger("error", "probe");
const store: CredentialSource = { get: (_module, field) => (field === "password" ? "secret" : undefined) };
const POLL = 10;

let dir: string;
let running: Set<number>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-exclusive-"));
  running = new Set([1001, 1002]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function probe(log: string[], options: { exclusive?: boolean; refuse?: () => boolean } = {}): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    ...(options.exclusive === false ? {} : { exclusiveSession: true }),
    credentials: {
      fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
    },
    tools: [],
    async createSession() {
      log.push("open");
      return {
        async healthcheck() {
          if (options.refuse?.() === true) throw new Error("rejected");
        },
        async close() {
          log.push("close");
        },
      };
    },
  });
}

function processOf(pid: number, adapter: Adapter<AdapterSession>): ModuleAccounts {
  const locks = createSessionLocks({ dir, pid, alive: (other) => running.has(other) });
  return new ModuleAccounts(adapter, {}, new RateLimiter(600), logger, { locks, lockPollMs: POLL });
}

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !done(); i += 1) await new Promise((tick) => setTimeout(tick, 5));
  expect(done()).toBe(true);
};

describe("a connector that allows one session per account", () => {
  it("opens in the first process and reports the holder in the second", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log));
    const second = processOf(1002, probe(log));

    await first.sync(store, "default", false);
    await second.sync(store, "default", false);

    expect(first.serving()).toBe(true);
    expect(second.serving()).toBe(false);
    expect(second.waiting()).toBe(true);
    expect(second.rows()).toEqual([
      { name: "default", primary: true, state: "unavailable", problem: "in use by another Pontix process (pid 1001)" },
    ]);
    // One upstream login, not two.
    expect(log).toEqual(["open"]);
    await first.close();
    await second.close();
  });

  it("takes the session over without a reconnect once the holder lets go", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log));
    const second = processOf(1002, probe(log));
    await first.sync(store, "default", false);
    await second.sync(store, "default", false);

    await first.close();
    await until(() => second.serving());

    expect(second.rows()[0]).toEqual({ name: "default", primary: true, state: "ready" });
    expect(second.waiting()).toBe(false);
    expect(log).toEqual(["open", "close", "open"]);
    const lease = second.resolve(undefined).runtime.borrow();
    lease.done();
    await second.close();
  });

  it("takes the session over when the holder crashed and its pid is gone", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log));
    const second = processOf(1002, probe(log));
    await first.sync(store, "default", false);
    await second.sync(store, "default", false);

    // No close: the process just stopped existing.
    running.delete(1001);
    await until(() => second.serving());

    expect(log).toEqual(["open", "open"]);
    await second.close();
  });

  it("keeps waiting beyond the bounded retries of an ordinary failure", async () => {
    const second = processOf(1002, probe([]));
    await processOf(1001, probe([])).sync(store, "default", false);
    await second.sync(store, "default", false);

    await new Promise((tick) => setTimeout(tick, POLL * 30));

    expect(second.waiting()).toBe(true);
    await second.close();
  });

  it("gives the lock back when the module is retired", async () => {
    const first = processOf(1001, probe([]));
    await first.sync(store, "default", false);
    expect(existsSync(join(dir, "probe.lock"))).toBe(true);

    await first.retire();

    expect(existsSync(join(dir, "probe.lock"))).toBe(false);
  });

  it("gives the lock back when the first open fails, so another process can try", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log, { refuse: () => true }));
    await first.sync(store, "default", false);

    expect(first.serving()).toBe(false);
    expect(first.waiting()).toBe(false);
    expect(existsSync(join(dir, "probe.lock"))).toBe(false);
    expect(log).toEqual(["open", "close"]);
  });

  it("stops asking once the module is retired", async () => {
    const log: string[] = [];
    await processOf(1001, probe(log)).sync(store, "default", false);
    const second = processOf(1002, probe(log));
    await second.sync(store, "default", false);

    await second.retire();
    running.delete(1001);
    await new Promise((tick) => setTimeout(tick, POLL * 10));

    expect(second.serving()).toBe(false);
    expect(log).toEqual(["open"]);
  });

  it("holds the lock for the life of the session, across a reload", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log));
    await first.sync(store, "default", false);

    await first.resolve(undefined).runtime.reload(store);

    expect(existsSync(join(dir, "probe.lock"))).toBe(true);
    expect(log).toEqual(["open", "open", "close"]);
    await first.close();
  });

  it("leaves a connector that does not declare it alone", async () => {
    const log: string[] = [];
    const first = processOf(1001, probe(log, { exclusive: false }));
    const second = processOf(1002, probe(log, { exclusive: false }));

    await first.sync(store, "default", false);
    await second.sync(store, "default", false);

    expect(first.serving() && second.serving()).toBe(true);
    expect(second.waiting()).toBe(false);
    expect(existsSync(join(dir, "probe.lock"))).toBe(false);
    expect(log).toEqual(["open", "open"]);
    await first.close();
    await second.close();
  });
});
