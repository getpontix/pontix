import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalHub, mcpSecretResolver } from "./hub.js";
import { FakeUpstream, fakeSupervisors, readOnly, stdioConfig, tool } from "./test-support/fake-upstream.js";

const logger = () => ({ info: vi.fn(), warn: vi.fn() });

function hubWith(upstreams: Record<string, FakeUpstream>, extra: { reserved?: () => ReadonlySet<string>; allowWrites?: boolean } = {}) {
  const supervisors = fakeSupervisors(upstreams);
  const log = logger();
  const changes = vi.fn();
  const hub = new ExternalHub({
    logger: log,
    options: { allowWrites: extra.allowWrites ?? true },
    reserved: extra.reserved ?? (() => new Set()),
    onChange: changes,
    createSupervisor: supervisors.create,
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
    opened.set("dokploy", "API_KEY", "the-api-key");
    opened.set("fuel", "PASSWORD", "a-connectors-password");
    return { secretsPath: path, secretKey: key };
  }

  it("reads mcp.<id>.<name> as the store's <id> and <name>", () => {
    const resolve = mcpSecretResolver(store(), () => false);
    expect(resolve("mcp.dokploy.API_KEY")).toBe("the-api-key");
  });

  it("finds nothing for a secret that is not set, or a key of another shape", () => {
    const resolve = mcpSecretResolver(store(), () => false);
    expect(resolve("mcp.dokploy.OTHER")).toBeUndefined();
    expect(resolve("dokploy.API_KEY")).toBeUndefined();
  });

  it("finds nothing with no store configured", () => {
    expect(mcpSecretResolver({}, () => false)("mcp.dokploy.API_KEY")).toBeUndefined();
  });

  it("never lends a connector's credentials to a server that shares its id", () => {
    const resolve = mcpSecretResolver(store(), (id) => id === "fuel");
    expect(resolve("mcp.fuel.PASSWORD")).toBeUndefined();
  });
});
