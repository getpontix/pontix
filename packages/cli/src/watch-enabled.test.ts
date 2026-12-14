import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, validateMcpServer, type McpServerConfig } from "@pontix/core";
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
