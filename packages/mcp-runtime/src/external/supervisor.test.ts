import { PontixError } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpstreamClient, UpstreamClientOptions } from "./client.js";
import { McpInstallError } from "./install.js";
import { StdioSupervisor, type PreparedLaunch, type StdioSupervisorOptions } from "./supervisor.js";

/** Stands in for UpstreamClient: the supervisor only connects, closes and hears about drops. */
class FakeClient {
  closed = 0;
  constructor(
    readonly options: UpstreamClientOptions,
    private readonly behaviour: () => Promise<void>,
  ) {}
  async connect() {
    await this.behaviour();
    return { name: "fake", version: "1" };
  }
  async close() {
    this.closed++;
  }
  drop() {
    this.options.onClose?.();
  }
}

const logger = { info: vi.fn(), warn: vi.fn() };
const launch: PreparedLaunch = { makeTransport: () => { throw new Error("unused"); }, secrets: ["s"] };

function setup(
  connects: (attempt: number) => Promise<void> | void = () => undefined,
  prepare: () => Promise<PreparedLaunch> = async () => launch,
  extra: Partial<StdioSupervisorOptions> = {},
) {
  const clients: FakeClient[] = [];
  const supervisor = new StdioSupervisor({
    serverId: "dokploy",
    prepare,
    logger,
    createClient: (_make, options) => {
      const attempt = clients.length;
      const client = new FakeClient(options, async () => connects(attempt));
      clients.push(client);
      return client as unknown as UpstreamClient;
    },
    ...extra,
  });
  return { supervisor, clients };
}

const down = () => new PontixError("upstream_unavailable", "Could not connect to the server: spawn ENOENT", { adapterId: "dokploy" });

beforeEach(() => {
  vi.useFakeTimers();
  logger.info.mockClear();
  logger.warn.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("StdioSupervisor", () => {
  it("installs, connects and becomes ready, announcing the client", async () => {
    const { supervisor, clients } = setup();
    const ready = vi.fn();
    supervisor.onReady(ready);
    expect(supervisor.status.state).toBe("stopped");

    await supervisor.start();
    expect(supervisor.status).toEqual({ state: "ready" });
    expect(supervisor.client).toBe(clients[0]);
    expect(ready).toHaveBeenCalledWith(clients[0]);
    expect(clients[0]!.options.secrets).toEqual(["s"]);
  });

  it("start() is a no-op while ready or starting", async () => {
    const { supervisor, clients } = setup();
    await Promise.all([supervisor.start(), supervisor.start()]);
    await supervisor.start();
    expect(clients).toHaveLength(1);
  });

  it("retries a failed connect with 1s, 2s, 4s... capped at 60s, each time with a new client", async () => {
    const { supervisor, clients } = setup(() => { throw down(); });
    await supervisor.start();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error).toEqual({ code: "upstream_unavailable", message: expect.stringContaining("ENOENT") });

    const delays: number[] = [];
    let total = 0;
    for (let i = 0; i < 9; i++) {
      const before = clients.length;
      // The wait is exactly the backoff: one millisecond short is not enough.
      const expected = Math.min(1_000 * 2 ** i, 60_000);
      delays.push(expected);
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(clients).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(clients).toHaveLength(before + 1);
      total += expected;
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(new Set(clients).size).toBe(clients.length);
    // Each failed client was closed before the next was made.
    expect(clients.slice(0, -1).every((c) => c.closed >= 1)).toBe(true);
    expect(total).toBeGreaterThan(0);
    await supervisor.stop();
  });

  it("reports when the next attempt is due", async () => {
    const { supervisor } = setup(() => { throw down(); }, undefined, { now: () => 5_000 });
    await supervisor.start();
    expect(supervisor.status.retryAt).toBe(6_000);
    await supervisor.stop();
  });

  it("reconnects after a drop, from 1s again, and announces the new client", async () => {
    const { supervisor, clients } = setup();
    const ready = vi.fn();
    supervisor.onReady(ready);
    await supervisor.start();
    clients[0]!.drop();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.client).toBeUndefined();
    expect(supervisor.status.error?.code).toBe("upstream_unavailable");

    await vi.advanceTimersByTimeAsync(999);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(2);
    expect(supervisor.status).toEqual({ state: "ready" });
    expect(ready).toHaveBeenCalledTimes(2);
    expect(ready).toHaveBeenLastCalledWith(clients[1]);
    await supervisor.stop();
  });

  it("resets the backoff once a connection has stayed up for the stable period", async () => {
    // Fails twice (1s, 2s), connects and stays up 30s, drops, and must wait 1s again, not 4s.
    const { supervisor, clients } = setup((attempt) => {
      if (attempt < 2) throw down();
    });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(supervisor.status.state).toBe("ready");
    await vi.advanceTimersByTimeAsync(30_000);
    clients[2]!.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(4);
    expect(supervisor.status.state).toBe("ready");
    await supervisor.stop();
  });

  it("keeps growing the backoff for a server that connects and drops at once (a crash loop)", async () => {
    const { supervisor, clients } = setup();
    await supervisor.start();
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      // Up for a second, well short of the stable period, then gone.
      await vi.advanceTimersByTimeAsync(1_000);
      clients[clients.length - 1]!.drop();
      const expected = Math.min(1_000 * 2 ** i, 60_000);
      waits.push(expected);
      const before = clients.length;
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(clients).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(clients).toHaveLength(before + 1);
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000]);
    await supervisor.stop();
  });

  it("a drop during the handshake followed by the connect rejecting schedules one retry", async () => {
    const clients: FakeClient[] = [];
    // This client reports a drop while still connecting, then rejects.
    const twice = new StdioSupervisor({
      serverId: "dokploy",
      prepare: async () => launch,
      logger,
      createClient: (_make, options) => {
        const client = new FakeClient(options, async () => {
          client.drop();
          throw down();
        });
        clients.push(client);
        return client as unknown as UpstreamClient;
      },
    });
    await twice.start();
    expect(twice.status.state).toBe("unavailable");
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    // One timer, so one new attempt; the second timer of the bug would make two.
    expect(clients).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(1);
    await twice.stop();
  });

  it.each([
    ["an install failure", new McpInstallError("npm_failed", "npm install failed")],
    ["an integrity mismatch", new McpInstallError("integrity_mismatch", "pinned x, got y")],
    ["a missing secret", Object.assign(new Error('The secret "k" is not set.'), { kind: "missing_secret" })],
  ])("does not retry %s", async (_name, problem) => {
    const prepare = vi.fn<() => Promise<PreparedLaunch>>(async () => { throw problem; });
    const { supervisor, clients } = setup(undefined, prepare);
    await supervisor.start();
    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.message).toBe(problem.message);
    expect(supervisor.status.error?.code).toBe((problem as { kind: string }).kind);
    expect(supervisor.status.retryAt).toBeUndefined();

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(clients).toHaveLength(0);

    // Fixing the cause and starting again is the way out.
    prepare.mockResolvedValueOnce(launch);
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    await supervisor.stop();
  });

  it("prepares again before every attempt, so a rotated secret is picked up", async () => {
    const prepare = vi.fn(async () => launch);
    const { supervisor } = setup((attempt) => { if (attempt === 0) throw down(); }, prepare);
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(prepare).toHaveBeenCalledTimes(2);
    await supervisor.stop();
  });

  it("stop() during backoff cancels the retry", async () => {
    const { supervisor, clients } = setup(() => { throw down(); });
    await supervisor.start();
    await supervisor.stop();
    expect(supervisor.status).toEqual({ state: "stopped" });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(clients).toHaveLength(1);
  });

  it("stop() closes the connected client, and is safe twice", async () => {
    const { supervisor, clients } = setup();
    await supervisor.start();
    await supervisor.stop();
    await supervisor.stop();
    expect(clients[0]!.closed).toBeGreaterThanOrEqual(1);
    expect(supervisor.client).toBeUndefined();
    expect(supervisor.status.state).toBe("stopped");
    // The close that stop() caused is not a drop: nothing reconnects.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(clients).toHaveLength(1);
  });

  it("stop() during a pending connect closes that client and never becomes ready", async () => {
    let release!: () => void;
    const { supervisor, clients } = setup(() => new Promise<void>((resolve) => { release = resolve; }));
    const ready = vi.fn();
    supervisor.onReady(ready);
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(supervisor.status.state).toBe("starting");

    await supervisor.stop();
    expect(clients[0]!.closed).toBeGreaterThanOrEqual(1);
    release();
    await started;
    expect(supervisor.status.state).toBe("stopped");
    expect(ready).not.toHaveBeenCalled();
    expect(supervisor.client).toBeUndefined();
  });

  it("stop() during a pending install never connects", async () => {
    let release!: () => void;
    const { supervisor, clients } = setup(undefined, () => new Promise<PreparedLaunch>((resolve) => { release = () => resolve(launch); }));
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    await supervisor.stop();
    release();
    await started;
    expect(clients).toHaveLength(0);
    expect(supervisor.status.state).toBe("stopped");
  });

  it("a connect that finishes after stop() is closed, not kept", async () => {
    let release!: () => void;
    const { supervisor, clients } = setup(() => new Promise<void>((resolve) => { release = resolve; }));
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    await supervisor.stop();
    release();
    await started;
    expect(clients[0]!.closed).toBeGreaterThanOrEqual(1);
    expect(supervisor.status.state).toBe("stopped");
  });

  it("start() while a retry waits tries at once with a fresh backoff", async () => {
    const { supervisor, clients } = setup((attempt) => { if (attempt < 3) throw down(); });
    await supervisor.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(2);
    await supervisor.start();
    expect(clients).toHaveLength(3);
    // Backoff restarted: the next wait after this failure is 1s, not 4s.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(4);
    expect(supervisor.status.state).toBe("ready");
    await supervisor.stop();
  });

  it("a failing ready listener does not take the server down", async () => {
    const { supervisor } = setup();
    supervisor.onReady(() => { throw new Error("listener bug"); });
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    await supervisor.stop();
  });
});
