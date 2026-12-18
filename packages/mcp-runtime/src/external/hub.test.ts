import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore, mcpSecretModule } from "@pontix/core";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileReadOnlyMemory } from "./state.js";
import { ExternalHub, RELIST_BACKOFF_MS, externalSupervisors, mcpSecretResolver, type SupervisorLike } from "./hub.js";
import { FakeUpstream, fakeSupervisors, readOnly, stdioConfig, tool } from "./test-support/fake-upstream.js";

const logger = () => ({ info: vi.fn(), warn: vi.fn() });

/** Timers the test runs by hand, so retries need no waiting. */
function manualTimers() {
  const pending: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  return {
    pending: () => pending.filter((t) => !t.cancelled),
    setTimeout: (fn: () => void, ms: number) => {
      const timer = { fn, ms, cancelled: false };
      pending.push(timer);
      return timer;
    },
    clearTimeout: (handle: unknown) => {
      (handle as { cancelled: boolean }).cancelled = true;
    },
    /** Runs the oldest timer still pending; returns its delay. */
    runNext: () => {
      const timer = pending.find((t) => !t.cancelled);
      if (timer === undefined) throw new Error("no timer pending");
      timer.cancelled = true;
      timer.fn();
      return timer.ms;
    },
  };
}

function hubWith(
  upstreams: Record<string, FakeUpstream>,
  extra: { reserved?: () => ReadonlySet<string>; allowWrites?: boolean; timers?: ReturnType<typeof manualTimers> } = {},
) {
  const supervisors = fakeSupervisors(upstreams);
  const log = logger();
  const changes = vi.fn();
  const hub = new ExternalHub({
    logger: log,
    options: { allowWrites: extra.allowWrites ?? true },
    reserved: extra.reserved ?? (() => new Set()),
    onChange: changes,
    createSupervisor: supervisors.create,
    ...(extra.timers === undefined ? {} : { timers: extra.timers }),
  });
  return { hub, log, changes, supervisors };
}

describe("forwarding", () => {
  it("passes mayWrite from the upstream's hint: false for read-only, true for everything else", async () => {
    const upstream = new FakeUpstream([readOnly("read"), tool("write")]);
    const { hub, supervisors } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig({ tools: { write: true } }) }, new Set());
    await vi.waitFor(() => expect(hub.has("s_write")).toBe(true));
    const spy = vi.spyOn(supervisors.made.get("s")![0]!.client!, "callTool");

    await hub.call("s_read", { a: 1 });
    await hub.call("s_write", { b: 2 });
    expect(spy.mock.calls).toEqual([
      ["read", { a: 1 }, { mayWrite: false }],
      ["write", { b: 2 }, { mayWrite: true }],
    ]);
    await hub.close();
  });

  it("answers a name it does not serve with an error, without touching an upstream", async () => {
    const upstream = new FakeUpstream([readOnly("read")]);
    const { hub } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig() }, new Set());
    const result = await hub.call("s_nothing", {});
    expect(result.isError).toBe(true);
    expect(upstream.calls).toEqual([]);
    await hub.close();
  });
});

describe("collisions", () => {
  it("leaves out a tool whose name a connector holds, says so once, and serves it when the name is free", async () => {
    let reserved = new Set(["s_read"]);
    const upstream = new FakeUpstream([readOnly("read"), readOnly("other")]);
    const { hub, log, changes } = hubWith({ s: upstream }, { reserved: () => reserved });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("s_other")).toBe(true));
    expect(hub.has("s_read")).toBe(false);
    hub.announce();
    hub.announce();
    expect(log.warn.mock.calls.filter(([message]) => message === "skipping a proxied tool")).toEqual([
      ["skipping a proxied tool", { server: "s", tool: "read", reason: "collision" }],
    ]);

    reserved = new Set();
    const before = changes.mock.calls.length;
    hub.announce();
    expect(hub.has("s_read")).toBe(true);
    expect(changes.mock.calls.length).toBe(before + 1);
    await hub.close();
  });

  it("does not announce when nothing a client sees changed", async () => {
    const upstream = new FakeUpstream([readOnly("read")]);
    const { hub, changes } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("s_read")).toBe(true));
    const before = changes.mock.calls.length;
    hub.announce();
    hub.announce();
    expect(changes.mock.calls.length).toBe(before);
    await hub.close();
  });
});

describe("setServers never rejects", () => {
  it("applies the rest when stopping one server fails, and says so", async () => {
    const stuck = new FakeUpstream([readOnly("x")]);
    const fresh = new FakeUpstream([readOnly("y")]);
    const { hub, log, changes, supervisors } = hubWith({ stuck, fresh });
    await hub.setServers({ stuck: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("stuck_x")).toBe(true));
    supervisors.made.get("stuck")![0]!.stop = () => Promise.reject(new Error("will not stop"));

    const before = changes.mock.calls.length;
    await expect(hub.setServers({ fresh: stdioConfig() }, new Set())).resolves.toBeUndefined();

    await vi.waitFor(() => expect(hub.has("fresh_y")).toBe(true));
    expect(hub.has("stuck_x")).toBe(false);
    expect(changes.mock.calls.length).toBeGreaterThan(before);
    expect(log.warn).toHaveBeenCalledWith("could not stop an mcp server", { server: "stuck", problem: "will not stop" });
    await hub.close();
  });
});

describe("servers that could not be set up", () => {
  it("recovers a server refused for a connector's id once the connector is gone, and drops it when one comes back", async () => {
    const upstream = new FakeUpstream([readOnly("x")]);
    const { hub, supervisors, log } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig() }, new Set(["s"]));
    expect(hub.statuses()).toMatchObject([{ id: "s", state: "unavailable", problem: expect.stringContaining("connector") }]);
    expect(supervisors.made.get("s")).toBeUndefined();

    await hub.connectorsChanged(new Set());
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));

    // The reverse: the connector arrives, and wins.
    await hub.connectorsChanged(new Set(["s"]));
    expect(hub.has("s_x")).toBe(false);
    expect(supervisors.made.get("s")![0]!.stops).toBe(1);
    expect(hub.statuses()).toMatchObject([{ id: "s", state: "unavailable", problem: expect.stringContaining("connector") }]);
    expect(log.warn).toHaveBeenCalledWith("mcp server unavailable", expect.objectContaining({ server: "s" }));
    await hub.close();
  });

  it("says a standing refusal once, not at every apply", async () => {
    const { hub, log } = hubWith({ s: new FakeUpstream() });
    await hub.setServers({ s: stdioConfig() }, new Set(["s"]));
    await hub.setServers({ s: stdioConfig() }, new Set(["s"]));
    await hub.connectorsChanged(new Set(["s", "other"]));
    expect(log.warn.mock.calls.filter(([message]) => message === "mcp server unavailable")).toHaveLength(1);
  });

  it("tries a failed setup again on the next setServers and on retryUnavailable", async () => {
    const upstream = new FakeUpstream([readOnly("x")]);
    const supervisors = fakeSupervisors({ s: upstream });
    let failures = 2;
    const hub = new ExternalHub({
      logger: logger(),
      options: { allowWrites: true },
      reserved: () => new Set(),
      onChange: vi.fn(),
      createSupervisor: (id, config): SupervisorLike => {
        if (failures-- > 0) throw new Error("transient");
        return supervisors.create(id, config);
      },
    });
    await hub.setServers({ s: stdioConfig() }, new Set());
    expect(hub.statuses()).toMatchObject([{ state: "unavailable", problem: "transient" }]);

    await hub.setServers({ s: stdioConfig() }, new Set());
    expect(hub.statuses()).toMatchObject([{ state: "unavailable", problem: "transient" }]);

    hub.retryUnavailable();
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));
    await hub.close();
  });
});

describe("a failed tools/list", () => {
  it("is retried with growing gaps, stops after the last, and says why while the list is unknown", async () => {
    const timers = manualTimers();
    const upstream = new FakeUpstream([readOnly("x")]);
    upstream.listFailures = 100;
    const { hub, supervisors } = hubWith({ s: upstream }, { timers });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.statuses()[0]?.listing).toBeDefined());
    expect(hub.has("s_x")).toBe(false);

    const gaps: number[] = [];
    for (let i = 0; i < RELIST_BACKOFF_MS.length; i++) {
      await vi.waitFor(() => expect(timers.pending()).toHaveLength(1));
      gaps.push(timers.runNext());
      await vi.waitFor(() => expect(upstream.listFailures).toBeLessThan(99 - i));
    }
    expect(gaps).toEqual([...RELIST_BACKOFF_MS]);
    // Retries are spent: nothing more is scheduled until the next ready or list_changed.
    await new Promise((done) => setTimeout(done, 30));
    expect(timers.pending()).toHaveLength(0);
    expect(hub.statuses()[0]?.listing).toContain("list failed");

    upstream.listFailures = 0;
    await upstream.announceChange();
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));
    expect(hub.statuses()[0]).not.toHaveProperty("listing");
    expect(supervisors.made.get("s")).toHaveLength(1);
    await hub.close();
  });

  it("recovers on a retry and clears the problem", async () => {
    const timers = manualTimers();
    const upstream = new FakeUpstream([readOnly("x")]);
    upstream.listFailures = 1;
    const { hub } = hubWith({ s: upstream }, { timers });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(timers.pending()).toHaveLength(1));

    timers.runNext();
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));
    expect(hub.statuses()[0]).not.toHaveProperty("listing");
    await hub.close();
  });

  it("offers none of a server's previous tools after a reconnect until a fresh list succeeds", async () => {
    const timers = manualTimers();
    const upstream = new FakeUpstream([readOnly("x")]);
    const { hub, supervisors } = hubWith({ s: upstream }, { timers });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));

    upstream.listFailures = 1;
    await supervisors.made.get("s")![0]!.reconnect();
    await vi.waitFor(() => expect(hub.statuses()[0]?.listing).toBeDefined());
    expect(hub.has("s_x")).toBe(false);

    timers.runNext();
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));
    await hub.close();
  });
});

describe("a closed hub", () => {
  it("starts nothing when an apply that was waiting on a drop resumes after close", async () => {
    const old = new FakeUpstream([readOnly("x")]);
    const fresh = new FakeUpstream([readOnly("y")]);
    const { hub, supervisors } = hubWith({ old, fresh });
    await hub.setServers({ old: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("old_x")).toBe(true));
    let release!: () => void;
    const original = supervisors.made.get("old")![0]!;
    original.stop = () => new Promise<void>((done) => { release = done; });

    const pending = hub.setServers({ fresh: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const closing = hub.close();
    release();
    await Promise.all([pending, closing]);

    expect(supervisors.made.get("fresh")).toBeUndefined();
    expect(hub.statuses()).toEqual([]);
  });

  it("ignores every later call", async () => {
    const upstream = new FakeUpstream([readOnly("x")]);
    const { hub, supervisors } = hubWith({ s: upstream });
    await hub.close();
    await hub.setServers({ s: stdioConfig() }, new Set());
    await hub.connectorsChanged(new Set(["z"]));
    hub.retryUnavailable();
    expect(supervisors.made.get("s")).toBeUndefined();
    expect(hub.statuses()).toEqual([]);
  });

  it("drops a list result that lands after close", async () => {
    const upstream = new FakeUpstream([readOnly("x")]);
    const { hub, changes, supervisors } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.has("s_x")).toBe(true));
    let land!: (tools: Tool[]) => void;
    vi.spyOn(supervisors.made.get("s")![0]!.client!, "listTools").mockImplementation(() => new Promise((done) => { land = done; }));
    await upstream.announceChange();
    await vi.waitFor(() => expect(land).toBeTypeOf("function"));

    await hub.close();
    const before = changes.mock.calls.length;
    land([readOnly("y")]);
    await new Promise((done) => setTimeout(done, 30));
    expect(changes.mock.calls.length).toBe(before);
    expect(hub.has("s_y")).toBe(false);
  });
});

describe("mcpSecretResolver", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function store() {
    const dir = mkdtempSync(join(tmpdir(), "pontix-secrets-"));
    dirs.push(dir);
    const path = join(dir, "secrets.json");
    const key = "k".repeat(40);
    const opened = SecretStore.open(path, key);
    opened.set(mcpSecretModule("dokploy"), "API_KEY", "the-api-key");
    // A connector's own credentials, stored under its module id.
    opened.set("fuel", "PASSWORD", "a-connectors-password");
    opened.set("dokploy", "TOKEN", "a-removed-connectors-token");
    return { secretsPath: path, secretKey: key };
  }

  it("reads mcp.<id>.<name> as the store's <id> and <name>", () => {
    const resolve = mcpSecretResolver(store(), () => false);
    expect(resolve("dokploy", "mcp.dokploy.API_KEY")).toBe("the-api-key");
  });

  it("finds nothing for a secret that is not set, or a key of another shape", () => {
    const resolve = mcpSecretResolver(store(), () => false);
    expect(resolve("dokploy", "mcp.dokploy.OTHER")).toBeUndefined();
    expect(resolve("dokploy", "dokploy.API_KEY")).toBeUndefined();
  });

  it("finds nothing with no store configured", () => {
    expect(mcpSecretResolver({}, () => false)("dokploy", "mcp.dokploy.API_KEY")).toBeUndefined();
  });

  it("never lends a connector's credentials to a server that shares its id", () => {
    const resolve = mcpSecretResolver(store(), (id) => id === "fuel");
    expect(resolve("fuel", "mcp.fuel.PASSWORD")).toBeUndefined();
  });

  it("never reads a connector's stored credentials, even one with the same id that is no longer loaded", () => {
    const resolve = mcpSecretResolver(store(), () => false);
    // `dokploy` the connector stored TOKEN; `dokploy` the MCP server must not see it.
    expect(resolve("dokploy", "mcp.dokploy.TOKEN")).toBeUndefined();
    // The same name in the MCP namespace is a different slot.
    expect(resolve("dokploy", "mcp.dokploy.API_KEY")).toBe("the-api-key");
  });

  it("lets a server read only its own namespace, and says once when it asks for another's", () => {
    const warn = vi.fn();
    const resolve = mcpSecretResolver(store(), () => false, { warn });
    // `fuel` is stored, but not under the asking server's namespace.
    expect(resolve("dokploy", "mcp.fuel.PASSWORD")).toBeUndefined();
    expect(resolve("dokploy", "mcp.fuel.PASSWORD")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("another server's secret"), { server: "dokploy", owner: "fuel" });
    // And its own still works.
    expect(resolve("dokploy", "mcp.dokploy.API_KEY")).toBe("the-api-key");
  });
});

describe("remembering read-only tools across runs", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const root = () => {
    const dir = mkdtempSync(join(tmpdir(), "pontix-state-"));
    dirs.push(dir);
    return dir;
  };
  const hubOn = (rootDir: string, upstream: FakeUpstream) => {
    const supervisors = fakeSupervisors({ s: upstream });
    return new ExternalHub({
      logger: logger(),
      options: { allowWrites: false },
      reserved: () => new Set(),
      onChange: vi.fn(),
      createSupervisor: supervisors.create,
      memory: fileReadOnlyMemory(rootDir),
    });
  };

  it("reports a tool that lost its hint while Pontix was down, in a new hub", async () => {
    const rootDir = root();
    const first = hubOn(rootDir, new FakeUpstream([readOnly("x"), readOnly("y")]));
    await first.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(first.has("s_x")).toBe(true));
    await first.close();

    const second = hubOn(rootDir, new FakeUpstream([tool("x"), readOnly("y")]));
    await second.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(second.statuses()[0]?.needsConsent).toEqual(["x"]));
    expect(second.has("s_y")).toBe(true);
    expect(second.definitions().map((t) => t.name)).toEqual(["s_y"]);
    await second.close();
  });

  it("does not report a tool that was never seen read-only", async () => {
    const rootDir = root();
    const hub = hubOn(rootDir, new FakeUpstream([tool("x")]));
    await hub.setServers({ s: stdioConfig() }, new Set());
    await vi.waitFor(() => expect(hub.statuses()[0]?.state).toBe("ready"));
    await new Promise((done) => setTimeout(done, 20));
    expect(hub.statuses()[0]?.needsConsent).toEqual([]);
    await hub.close();
  });

  it("keeps only tool names, privately, and treats a missing or corrupt file as empty", () => {
    const rootDir = root();
    const memory = fileReadOnlyMemory(rootDir);
    expect(memory.load("s")).toEqual([]);

    memory.save("s", ["b", "a"]);
    const file = join(rootDir, "s", "state.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ readOnlyTools: ["a", "b"] });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(memory.load("s")).toEqual(["a", "b"]);

    writeFileSync(file, "{ half");
    expect(memory.load("s")).toEqual([]);
    mkdirSync(join(rootDir, "t"));
    writeFileSync(join(rootDir, "t", "state.json"), JSON.stringify({ readOnlyTools: ["ok", 5, null] }));
    expect(memory.load("t")).toEqual(["ok"]);
  });
});

describe("the call timeout", () => {
  it("is handed to the client the supervisor builds, from limits.callTimeoutMs", () => {
    const create = externalSupervisors({ rootDir: "/tmp/x", logger: logger(), resolveSecret: () => undefined });
    const supervisor = create("s", stdioConfig({ limits: { callTimeoutMs: 1234 } })) as unknown as { options: { client?: { callTimeoutMs?: number } } };
    // Reads the supervisor's own options: the only place the wiring is visible without spawning a server.
    expect(supervisor.options.client?.callTimeoutMs).toBe(1234);
    const plain = create("t", stdioConfig()) as unknown as { options: { client?: unknown } };
    expect(plain.options.client).toBeUndefined();
  });
});

describe("a restricted caller", () => {
  const limit = (over: { sees?: boolean; writes?: boolean; accounts?: boolean } = {}) => ({
    sees: () => over.sees ?? true,
    writes: over.writes ?? false,
    accountFilter: () => (over.accounts === true ? () => true : undefined),
  });

  async function started() {
    const upstream = new FakeUpstream([readOnly("read"), tool("write")]);
    const { hub, supervisors } = hubWith({ s: upstream });
    await hub.setServers({ s: stdioConfig({ tools: { write: true } }) }, new Set());
    await vi.waitFor(() => expect(hub.has("s_write")).toBe(true));
    const entry = (name: string) => hub.catalogue().find((candidate) => candidate.name === name)!;
    return { hub, upstream, entry, supervisors };
  }

  it("is refused a tool outside its scope, a write without write access and an account limit, before anything is sent", async () => {
    const { hub, upstream, entry } = await started();
    const via = (restriction: ReturnType<typeof limit>) => ({ via: "rest" as const, tokenId: "t", restriction });

    expect(await entry("s_read").invoke({}, via(limit({ sees: false })))).toMatchObject({ ok: false, reason: "token_scope" });
    expect(await entry("s_write").invoke({}, via(limit()))).toMatchObject({ ok: false, reason: "token_scope" });
    // An external server has no accounts, so a limit on them cannot be met.
    expect(await entry("s_read").invoke({}, via(limit({ accounts: true })))).toMatchObject({ ok: false, reason: "token_scope" });
    expect(upstream.calls).toEqual([]);
    await hub.close();
  });

  it("runs a read tool in scope and a write tool with write access", async () => {
    const { hub, upstream, entry } = await started();
    const via = (restriction: ReturnType<typeof limit>) => ({ via: "rest" as const, tokenId: "t", restriction });
    expect(await entry("s_read").invoke({}, via(limit()))).toMatchObject({ ok: true });
    expect(await entry("s_write").invoke({}, via(limit({ writes: true })))).toMatchObject({ ok: true });
    expect(upstream.calls).toHaveLength(2);
    await hub.close();
  });
});
