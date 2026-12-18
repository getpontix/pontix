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
import { ModuleRuntime } from "./runtime.js";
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
  return new ModuleAccounts(adapter, {}, new RateLimiter(600), logger, { locks, lockPollMs: POLL, drainMs: 50 });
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
    // Closed before the next one opens, never the other way round.
    expect(log).toEqual(["open", "close", "open"]);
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

/** The most sessions the log ever shows open at once. */
function mostOpen(log: string[]): number {
  let open = 0;
  let most = 0;
  for (const line of log) {
    open += line === "open" ? 1 : line === "close" ? -1 : 0;
    most = Math.max(most, open);
  }
  return most;
}

/** A store whose password the test changes, like the panel does. */
function changing(initial: string): CredentialSource & { set(value: string): void } {
  let password = initial;
  return {
    get: (_module, field) => (field === "password" ? password : undefined),
    set: (value) => {
      password = value;
    },
  };
}

describe("replacing the session of an exclusive connector", () => {
  it("never has two sessions open, across several reloads", async () => {
    const log: string[] = [];
    const accounts = processOf(1001, probe(log));
    const source = changing("one");
    await accounts.sync(source, "default", false);

    for (const password of ["two", "three", "four"]) {
      source.set(password);
      await accounts.sync(source, "default", true);
    }

    expect(mostOpen(log)).toBe(1);
    expect(log).toEqual(["open", "close", "open", "close", "open", "close", "open"]);
    expect(existsSync(join(dir, "probe.lock"))).toBe(true);
    await accounts.close();
  });

  it("refuses new calls while it drains, and closes once the call in flight returns", async () => {
    const log: string[] = [];
    const accounts = processOf(1001, probe(log));
    const source = changing("one");
    await accounts.sync(source, "default", false);
    const runtime = accounts.resolve(undefined).runtime;
    const lease = runtime.borrow();

    source.set("two");
    const reloading = accounts.sync(source, "default", true);
    await new Promise((tick) => setTimeout(tick, 10));

    expect(() => runtime.borrow()).toThrow(/reconnecting/);
    expect(log).toEqual(["open"]);
    lease.done();
    await reloading;
    expect(log).toEqual(["open", "close", "open"]);
    runtime.borrow().done();
    await accounts.close();
  });

  it("closes anyway once the drain bound passes, and a late return does not close twice", async () => {
    const log: string[] = [];
    const accounts = processOf(1001, probe(log)); // drainMs is 50
    const source = changing("one");
    await accounts.sync(source, "default", false);
    const lease = accounts.resolve(undefined).runtime.borrow();

    source.set("two");
    await accounts.sync(source, "default", true);

    expect(log).toEqual(["open", "close", "open"]);
    lease.done();
    await new Promise((tick) => setTimeout(tick, 10));
    expect(log).toEqual(["open", "close", "open"]);
    await accounts.close();
  });

  it("is unavailable when the new credentials fail, holds the lock, and is tried again", async () => {
    const log: string[] = [];
    let refuse = false;
    const accounts = processOf(1001, probe(log, { refuse: () => refuse }));
    const source = changing("one");
    await accounts.sync(source, "default", false);

    refuse = true;
    source.set("two");
    const retry = await accounts.sync(source, "default", true);

    expect(retry).toBe(true);
    expect(accounts.serving()).toBe(false);
    expect(accounts.rows()[0]).toMatchObject({ state: "unavailable", problem: "rejected" });
    expect(() => accounts.resolve(undefined)).toThrow(/not available: rejected/);
    // Nobody else may connect meanwhile.
    expect(existsSync(join(dir, "probe.lock"))).toBe(true);
    expect(await processOf(1002, probe(log)).sync(source, "default", false)).toBe(false);

    refuse = false;
    await accounts.sync(source, "default", true);

    expect(accounts.serving()).toBe(true);
    expect(accounts.rows()[0]).toEqual({ name: "default", primary: true, state: "ready" });
    expect(mostOpen(log)).toBe(1);
    await accounts.close();
  });

  it("keeps a non-exclusive connector's old behaviour: the new session opens first", async () => {
    const log: string[] = [];
    const accounts = processOf(1001, probe(log, { exclusive: false }));
    const source = changing("one");
    await accounts.sync(source, "default", false);

    source.set("two");
    await accounts.sync(source, "default", true);

    expect(log).toEqual(["open", "open", "close"]);
    await accounts.close();
  });
});

describe("switching an exclusive module off and on", () => {
  it("opens the new session only after the old one has fully closed", async () => {
    const log: string[] = [];
    const old = processOf(1001, probe(log));
    await old.sync(store, "default", false);
    const lease = old.resolve(undefined).runtime.borrow();

    // Switched off with a call still running: its session stays open.
    await old.retire();
    const again = processOf(1001, probe(log)); // the same process, started again
    await again.sync(store, "default", false);
    expect(again.serving()).toBe(false);
    expect(again.rows()[0]?.problem).toMatch(/still closing/);
    expect(log).toEqual(["open"]);

    lease.done();
    await until(() => again.serving());

    expect(log).toEqual(["open", "close", "open"]);
    expect(mostOpen(log)).toBe(1);
    await again.close();
  });

  it("does the same when an account is removed and added back", async () => {
    const log: string[] = [];
    const accounts = processOf(1001, probe(log));
    const names = { list: ["work"] };
    const withAccounts: CredentialSource & { accountsFor(module: string): string[] } = {
      ...store,
      accountsFor: () => names.list,
    };
    await accounts.sync(withAccounts, "default", false);
    expect(log).toEqual(["open", "open"]);

    names.list = [];
    await accounts.sync(withAccounts, "default", false);
    names.list = ["work"];
    await accounts.sync(withAccounts, "default", false);
    await until(() => accounts.rows().every((row) => row.state === "ready"));

    expect(log).toEqual(["open", "open", "close", "open"]);
    await accounts.close();
  });
});

describe("an exclusive runtime reloaded concurrently, or closed mid-reload", () => {
  /** An exclusive adapter whose logins wait for the test, and which counts live sessions. */
  function gated() {
    const log: string[] = [];
    let live = 0;
    let most = 0;
    const gates: Array<() => void> = [];
    let hold = false;
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      exclusiveSession: true,
      credentials: {
        fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
      },
      tools: [],
      async createSession() {
        if (hold) await new Promise<void>((go) => gates.push(go));
        live += 1;
        most = Math.max(most, live);
        log.push("open");
        return {
          async healthcheck() {},
          async close() {
            live -= 1;
            log.push("close");
          },
        };
      },
    });
    return {
      adapter,
      log,
      live: () => live,
      most: () => most,
      hold: (on: boolean) => {
        hold = on;
      },
      /** Lets the oldest waiting login finish. */
      step: async () => {
        gates.shift()?.();
      },
      waiting: () => gates.length,
    };
  }
  const open = (adapter: Adapter<AdapterSession>) =>
    ModuleRuntime.open(adapter, {}, store, new RateLimiter(600), logger, { drainMs: 20 });

  it("serializes overlapping reloads: never two sessions, none orphaned", async () => {
    const probe = gated();
    const runtime = await open(probe.adapter);
    probe.hold(true);

    const first = runtime.reload(store);
    const second = runtime.reload(store);
    await until(() => probe.waiting() === 1);
    // Only the first has reached the login; the second waits its turn.
    expect(probe.waiting()).toBe(1);
    await probe.step();
    await until(() => probe.waiting() === 1);
    await probe.step();
    await Promise.all([first, second]);

    expect(probe.most()).toBe(1);
    expect(probe.live()).toBe(1);
    runtime.borrow().done();
    await runtime.close();
    expect(probe.live()).toBe(0);
  });

  it("closes the session a reload finishes connecting after close(), and keeps nothing", async () => {
    const probe = gated();
    const released: number[] = [];
    const lock = { acquired: true as const, release: async () => void released.push(1) };
    const runtime = await ModuleRuntime.open(probe.adapter, {}, store, new RateLimiter(600), logger, { lock, drainMs: 20 });
    probe.hold(true);

    const reloading = runtime.reload(store);
    await until(() => probe.waiting() === 1);

    await runtime.close();
    // The lock waits for the session that is still connecting.
    expect(released).toEqual([]);
    await probe.step();
    const outcome = await reloading;

    expect(outcome.swapped).toBe(false);
    expect(probe.live()).toBe(0);
    expect(probe.most()).toBe(1);
    expect(released).toEqual([1]);
  });

  it("gives the lock back even when a session refuses to close", async () => {
    const released: number[] = [];
    const lock = { acquired: true as const, release: async () => void released.push(1) };
    const stubborn = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      exclusiveSession: true,
      credentials: {
        fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
      },
      tools: [],
      async createSession() {
        return {
          async healthcheck() {},
          async close() {
            throw new Error("socket hung up");
          },
        };
      },
    });
    const runtime = await ModuleRuntime.open(stubborn, {}, store, new RateLimiter(600), logger, { lock, drainMs: 20 });

    await runtime.close();

    expect(released).toEqual([1]);
  });
});

describe("a connector that declares its server URL badly", () => {
  const field = (extra: Record<string, unknown>) => ({
    name: "serverUrl",
    env: "PONTIX_PROBE_SERVER_URL",
    description: "u",
    secret: false,
    required: true,
    kind: "serverUrl" as const,
    ...extra,
  });

  it.each([
    ["secret", { secret: true }],
    ["optional", { required: false }],
  ])("is refused before any session is created when the field is %s", async (_label, extra) => {
    let sessions = 0;
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [field(extra)] },
      tools: [],
      async createSession() {
        sessions += 1;
        return { async healthcheck() {}, async close() {} } as unknown as AdapterSession;
      },
    });
    await expect(
      ModuleRuntime.open(adapter, { PONTIX_PROBE_SERVER_URL: "https://ci.example.com" }, undefined, new RateLimiter(600), logger),
    ).rejects.toThrow(/server URL field/);
    expect(sessions).toBe(0);
  });
});
