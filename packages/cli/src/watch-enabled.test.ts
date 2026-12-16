import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DENY_EVERYTHING, NO_PERMISSIONS, createLogger, parsePermissions, validateMcpServer, type McpServerConfig, type PermissionPolicy } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelStamp, watchEnabled } from "./watch-enabled.js";

/**
 * Following the panel's file while the server runs. Polled quickly here; the
 * real interval is two seconds and nothing else about it differs.
 */
const INSTALLED = ["alpha", "beta", "gamma"] as const;

let dir: string;
let path: string;
let applied: string[][];
let stop: () => void;

const write = (content: unknown) =>
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));

/** Differently sized each time, so a rewrite in the same millisecond still changes the stamp. */
const choose = (enabled: string[]) => write({ enabled, note: "x".repeat(applied.length + enabled.join("").length) });

function watch(initial: readonly string[], since?: string): void {
  stop = watchEnabled({
    installed: INSTALLED,
    applied: initial,
    path,
    pollMs: 10,
    ...(since === undefined ? {} : { since }),
    logger: createLogger("error", "test"),
    setEnabled: async (ids) => {
      applied.push([...ids]);
    },
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-watch-"));
  path = join(dir, "panel.json");
  applied = [];
  write({ enabled: ["alpha"] });
});
afterEach(() => {
  stop?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("following the panel's file", () => {
  it("applies a change made after the startup read but before the watcher began", async () => {
    const since = panelStamp(path);
    choose(["alpha", "beta"]);

    watch(["alpha"], since);

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("applies the modules the file now lists", async () => {
    watch(["alpha"]);

    choose(["alpha", "beta"]);

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("ignores ids that are not installed", async () => {
    watch(["alpha"]);

    choose(["beta", "lupa"]);

    await vi.waitFor(() => expect(applied).toEqual([["beta"]]));
  });

  it("serves none for an empty list", async () => {
    watch(["alpha"]);

    choose([]);

    await vi.waitFor(() => expect(applied).toEqual([[]]));
  });

  it("serves everything installed when the file is deleted", async () => {
    watch(["alpha"]);

    unlinkSync(path);

    await vi.waitFor(() => expect(applied).toEqual([[...INSTALLED]]));
  });

  it("with no choice recorded, runs what `whenNoChoice` says and not every installed module", async () => {
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      whenNoChoice: () => ["alpha", "beta"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
    });

    unlinkSync(path);

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("keeps the current set for a truncated or invalid file", async () => {
    watch(["alpha"]);

    write('{ "enabled": ["alp');
    await new Promise((done) => setTimeout(done, 100));
    // The padding makes this file a different size from the truncated one above,
    // so the watcher's mtime/size stamp differs between the two writes even when
    // both land inside the same timestamp tick.
    write('{"enabled":"alpha","pad":"xxxxxxxxxxxxxxxx"}');
    await new Promise((done) => setTimeout(done, 100));

    expect(applied).toEqual([]);

    // And it still follows once the file is whole again.
    choose(["gamma"]);
    await vi.waitFor(() => expect(applied).toEqual([["gamma"]]));
  });

  it("does not apply a change that selects what is already being served", async () => {
    watch(["alpha"]);

    write({ enabled: ["alpha", "lupa"] });
    await new Promise((done) => setTimeout(done, 100));

    expect(applied).toEqual([]);
  });
});

describe("following the panel's third-party consent", () => {
  let consents: unknown[];
  const padel = (kinds: string[]) => ({ padel: { roster: kinds } });
  const writeConsent = (enabled: string[], consent: unknown) =>
    write({ enabled, thirdPartyConsent: consent, note: "x".repeat(JSON.stringify(consent).length) });

  function watchConsent(initial: unknown = {}): void {
    consents = [];
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
      thirdPartyConsent: initial as Record<string, Record<string, string[]>>,
      setThirdPartyConsent: async (consent) => {
        consents.push(consent);
      },
    });
  }

  it("delivers a consent change without touching the modules", async () => {
    watchConsent();

    writeConsent(["alpha"], padel(["names"]));

    await vi.waitFor(() => expect(consents).toEqual([padel(["names"])]));
    expect(applied).toEqual([]);
  });

  it("delivers a revoked consent, and an emptied file, as no consent", async () => {
    watchConsent(padel(["names"]));

    writeConsent(["alpha"], {});
    await vi.waitFor(() => expect(consents).toEqual([{}]));
  });

  it("treats a deleted file as no consent", async () => {
    watchConsent(padel(["names"]));

    unlinkSync(path);

    await vi.waitFor(() => expect(consents).toEqual([{}]));
  });

  it("does not deliver a consent that is already being served", async () => {
    watchConsent(padel(["email addresses", "names"]));

    writeConsent(["alpha"], padel(["names", "email addresses"]));
    await new Promise((done) => setTimeout(done, 100));

    expect(consents).toEqual([]);
  });

  it("keeps the current consent for an unreadable file", async () => {
    watchConsent(padel(["names"]));

    write('{ "enabled": ["alp');
    await new Promise((done) => setTimeout(done, 100));

    expect(consents).toEqual([]);
  });

  it("delivers a change to the modules and to the consent together", async () => {
    watchConsent();

    writeConsent(["alpha", "beta"], padel(["names"]));

    await vi.waitFor(() => expect(consents).toEqual([padel(["names"])]));
    expect(applied).toEqual([["alpha", "beta"]]);
  });
});

describe("following the panel's permissions", () => {
  let policies: PermissionPolicy[] = [];
  let order: string[] = [];
  const deny = (tool: string) => ({ alpha: { deny: [{ tool }] } });
  const writePermissions = (enabled: string[], permissions: unknown) =>
    write({ enabled, permissions, note: "x".repeat(JSON.stringify(permissions ?? 0).length + order.length) });

  function watchPermissions(initial: PermissionPolicy = NO_PERMISSIONS, settle = 0): void {
    policies = [];
    order = [];
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        order.push(`enabled:${ids.join(",")}`);
        applied.push([...ids]);
      },
      permissions: initial,
      setPermissions: async (policy) => {
        order.push("permissions:begin");
        // Slow on purpose: whatever comes after must wait for this to finish.
        await new Promise((done) => setTimeout(done, settle));
        policies.push(policy);
        order.push("permissions:end");
      },
    });
  }

  it("delivers a changed policy without touching the modules", async () => {
    watchPermissions();

    writePermissions(["alpha"], deny("look"));

    await vi.waitFor(() => expect(policies).toHaveLength(1));
    expect(policies[0]?.connectors.get("alpha")?.deny).toEqual([{ tool: "look" }]);
    expect(applied).toEqual([]);
  });

  it("applies the policy before it enables a module, so the module never starts under the older, laxer one", async () => {
    watchPermissions(NO_PERMISSIONS, 60);

    writePermissions(["alpha", "beta"], deny("look"));

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
    expect(order).toEqual(["permissions:begin", "permissions:end", "enabled:alpha,beta"]);
  });

  it("delivers a removed key, and a deleted file, as no policy", async () => {
    watchPermissions(parsePermissions(deny("look")).policy);

    write({ enabled: ["alpha"] });
    await vi.waitFor(() => expect(policies).toEqual([NO_PERMISSIONS]));

    stop();
    watchPermissions(parsePermissions(deny("look")).policy);
    unlinkSync(path);
    await vi.waitFor(() => expect(policies).toEqual([NO_PERMISSIONS]));
  });

  it("does not deliver a policy that is already being served, whatever the key order", async () => {
    watchPermissions(parsePermissions({ alpha: { deny: [{ tool: "look" }] }, beta: { deny: [{}] } }).policy);

    writePermissions(["alpha"], { beta: { deny: [{}] }, alpha: { deny: [{ tool: "look" }] } });
    await new Promise((done) => setTimeout(done, 100));

    expect(policies).toEqual([]);
  });

  it("keeps the current policy for a file that cannot be read", async () => {
    watchPermissions(parsePermissions(deny("look")).policy);

    write('{ "enabled": ["alp');
    await new Promise((done) => setTimeout(done, 100));

    expect(policies).toEqual([]);
  });

  it("applies the file's policy when it becomes readable again, for a server that started without being able to read it", async () => {
    // The state a server starts in when the file is unreadable: deny everything.
    watchPermissions(DENY_EVERYTHING);

    write("{ still half");
    await new Promise((done) => setTimeout(done, 60));
    expect(policies).toEqual([]);

    writePermissions(["alpha"], deny("look"));

    await vi.waitFor(() => expect(policies).toHaveLength(1));
    expect(policies[0]?.denyAll).toBe(false);
  });

  // Root reads any file, so there the first half cannot be set up.
  it.skipIf(process.getuid?.() === 0)("reads a file again until it can, though its stamp has not changed", async () => {
    writePermissions(["alpha"], deny("look"));
    chmodSync(path, 0o000);
    watchPermissions(DENY_EVERYTHING);
    await new Promise((done) => setTimeout(done, 60));
    expect(policies).toEqual([]);

    chmodSync(path, 0o600);

    await vi.waitFor(() => expect(policies).toHaveLength(1));
    expect(policies[0]?.denyAll).toBe(false);
  });

  it("delivers a file that is not an object as a policy that denies everything", async () => {
    watchPermissions();

    writePermissions(["alpha"], "nonsense");

    await vi.waitFor(() => expect(policies).toHaveLength(1));
    expect(policies[0]?.denyAll).toBe(true);
  });

  it("hands a deny over while an earlier edit is still starting a module, and applies that edit's modules afterwards", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const started: string[][] = [];
    policies = [];
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        started.push([...ids]);
        // The first start hangs, as a module that is slow to log in does.
        if (started.length === 1) await hold;
      },
      permissions: NO_PERMISSIONS,
      setPermissions: async (policy) => {
        policies.push(policy);
      },
    });

    choose(["alpha", "beta"]);
    await vi.waitFor(() => expect(started).toEqual([["alpha", "beta"]]));

    // A second edit while that start hangs: a deny and one more module.
    write({ enabled: ["alpha", "beta", "gamma"], permissions: deny("look"), note: "second edit" });

    await vi.waitFor(() => expect(policies).toHaveLength(1));
    // Handed over with the start still hanging, and the second edit's module not yet applied.
    expect(started).toEqual([["alpha", "beta"]]);

    release();
    await vi.waitFor(() => expect(started).toEqual([["alpha", "beta"], ["alpha", "beta", "gamma"]]));
    // Not handed over a second time with the modules.
    expect(policies).toHaveLength(1);
  });

  it("hands a consent over without waiting for the rules of the same edit, so an older one never lands last", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const consents: unknown[] = [];
    policies = [];
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async () => undefined,
      permissions: NO_PERMISSIONS,
      // Live when called, settled only when the runtime's queue gets to it.
      setPermissions: async (policy) => {
        policies.push(policy);
        await hold;
      },
      thirdPartyConsent: {},
      setThirdPartyConsent: async (consent) => {
        consents.push(consent);
      },
    });

    const granted = { alpha: { look: ["names"] } };
    write({ enabled: ["alpha"], permissions: deny("other"), thirdPartyConsent: granted });
    await vi.waitFor(() => expect(consents).toEqual([granted]));

    // Withdrawn while the rules of the first edit are still being reconciled.
    write({ enabled: ["alpha"], permissions: deny("other") });
    await vi.waitFor(() => expect(consents).toEqual([granted, {}]));

    release();
    await new Promise((done) => setTimeout(done, 60));
    expect(consents).toEqual([granted, {}]);
    expect(policies).toHaveLength(1);
  });

  it("says out loud that the rules are gone when the file that held them is deleted, and goes on with no rules", async () => {
    const warned: string[] = [];
    const logger = { warn: (message: string) => warned.push(message), info: () => undefined, error: () => undefined, debug: () => undefined };
    const held = parsePermissions(deny("look")).policy;
    policies = [];
    writePermissions(["alpha"], deny("look"));
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: logger as never,
      setEnabled: async () => undefined,
      permissions: held,
      setPermissions: async (policy) => {
        policies.push(policy);
      },
    });

    unlinkSync(path);

    await vi.waitFor(() => expect(policies).toEqual([NO_PERMISSIONS]));
    expect(warned.filter((message) => message.includes("no longer apply"))).toHaveLength(1);
  });

  it("does not warn about a deleted file that held no rules", async () => {
    const warned: string[] = [];
    const logger = { warn: (message: string) => warned.push(message), info: () => undefined, error: () => undefined, debug: () => undefined };
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: logger as never,
      setEnabled: async () => undefined,
      permissions: NO_PERMISSIONS,
      setPermissions: async () => undefined,
    });

    unlinkSync(path);
    await new Promise((done) => setTimeout(done, 80));

    expect(warned).toEqual([]);
  });

  it("logs what is wrong in the rules once per change of it, also when the rules come out the same", async () => {
    const warned: string[] = [];
    const logger = { warn: (_m: string, f: { path: string }) => warned.push(f.path), info: () => undefined, error: () => undefined, debug: () => undefined };
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: logger as never,
      setEnabled: async () => undefined,
      permissions: NO_PERMISSIONS,
      setPermissions: async () => undefined,
    });

    // `../x` is not a connector id: ignored, so the rules are the same as none.
    write({ enabled: ["alpha"], permissions: { "../x": {} }, note: "1" });
    await vi.waitFor(() => expect(warned).toEqual(["permissions.../x"]));

    // Another edit with the same problem: not said again.
    write({ enabled: ["alpha"], permissions: { "../x": {} }, note: "22" });
    await new Promise((done) => setTimeout(done, 80));
    expect(warned).toEqual(["permissions.../x"]);

    // A different problem is said.
    write({ enabled: ["alpha"], permissions: { "../y": {} }, note: "333" });
    await vi.waitFor(() => expect(warned).toEqual(["permissions.../x", "permissions.../y"]));
  });

  it("is not followed when the host offers no way to apply it", async () => {
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
    });

    writePermissions(["alpha"], deny("look"));
    await new Promise((done) => setTimeout(done, 100));

    expect(applied).toEqual([]);
  });
});

describe("following the panel's MCP servers", () => {
  let servers: unknown[];
  const entry = (tools: Record<string, boolean>) => ({
    transport: "stdio",
    package: "@dokploy/mcp",
    version: "1.2.3",
    enabled: true,
    tools,
  });
  const writeServers = (mcpServers: unknown) =>
    write({ enabled: ["alpha"], mcpServers, note: "x".repeat(JSON.stringify(mcpServers).length) });

  function watchServers(initial: Record<string, McpServerConfig> = {}): void {
    servers = [];
    stop = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
      mcpServers: initial,
      setMcpServers: async (next) => {
        servers.push(next);
      },
    });
  }

  it("delivers a changed server set without touching the modules", async () => {
    watchServers();

    writeServers({ dokploy: entry({ "project-all": true }) });

    await vi.waitFor(() => expect(servers).toHaveLength(1));
    expect(servers[0]).toMatchObject({ dokploy: { transport: "stdio", tools: { "project-all": true } } });
    expect(applied).toEqual([]);
  });

  it("delivers the removal of every server when the key goes", async () => {
    watchServers();
    writeServers({ dokploy: entry({}) });
    await vi.waitFor(() => expect(servers).toHaveLength(1));

    write({ enabled: ["alpha"], note: "no servers any more" });

    await vi.waitFor(() => expect(servers).toEqual([expect.anything(), {}]));
  });

  it("keeps running servers when the file becomes unreadable: no removal is delivered", async () => {
    const running = validateMcpServer("dokploy", entry({ "project-all": true }));
    watchServers({ dokploy: running });

    write('{ "enabled": ["alp');
    await new Promise((done) => setTimeout(done, 100));
    expect(servers).toEqual([]);

    // The same watcher is alive and does follow a later, readable change.
    writeServers({});
    await vi.waitFor(() => expect(servers).toEqual([{}]));
  });

  it("does not deliver a set that is already running", async () => {
    watchServers();
    write({ enabled: ["alpha"], note: "same, nothing configured" });
    await new Promise((done) => setTimeout(done, 100));
    expect(servers).toEqual([]);
  });

  it("is not followed when the host offers no way to apply it, and would be with one", async () => {
    const quiet = vi.fn();
    const followed: unknown[] = [];
    const logger = { ...createLogger("error", "test"), warn: quiet };
    const without = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger,
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
    });
    const withIt = watchEnabled({
      installed: INSTALLED,
      applied: ["alpha"],
      path,
      pollMs: 10,
      logger,
      setEnabled: async () => undefined,
      mcpServers: {},
      setMcpServers: async (next) => {
        followed.push(next);
      },
    });
    stop = () => {
      without();
      withIt();
    };

    writeServers({ dokploy: entry({}) });

    // The watcher that can apply it does; the one that cannot saw the same
    // change and neither applied anything nor complained.
    await vi.waitFor(() => expect(followed).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 50));
    expect(applied).toEqual([]);
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe("a list of modules that grows while the server runs", () => {
  const follow = (installed: string[], initial: string[]): void => {
    stop = watchEnabled({
      installed: () => installed,
      applied: initial,
      path,
      pollMs: 10,
      logger: createLogger("error", "test"),
      setEnabled: async (ids) => {
        applied.push([...ids]);
      },
    });
  };

  it("starts a module the panel switched on before it was loaded, as soon as it is", async () => {
    const installed = ["alpha"];
    choose(["alpha", "beta"]);
    follow(installed, ["alpha"]);
    // The file lists beta and the server does not have it yet: nothing to apply.
    await new Promise((done) => setTimeout(done, 60));
    expect(applied).toEqual([]);

    installed.push("beta");
    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("stops serving a module that left the list", async () => {
    const installed = ["alpha", "beta"];
    choose(["alpha", "beta"]);
    follow(installed, ["alpha", "beta"]);
    installed.pop();
    await vi.waitFor(() => expect(applied).toEqual([["alpha"]]));
  });
});
