import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PontixError, SecretStore, mcpSecretModule, toolFingerprint } from "@pontix/core";
import { McpInstallError, McpLaunchError, mcpServersDir, scrubSecrets } from "@pontix/mcp-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secretResolver, mcpServersRoot, type McpTestDeps, type McpTestLimits, type TestClient } from "./mcp-server-test.js";
import { expectedHosts, parseMcpServersRoute } from "./mcp-servers-api.js";
import { request as httpRequest } from "node:http";
import { createPanel } from "./server.js";
import { startUpstream, type Upstream, type UpstreamOptions } from "./test-support/http-upstream.js";

const PASSPHRASE = "a-long-enough-passphrase";
const KEY = "0123456789abcdef0123456789abcdef";
const SECRET_VALUE = "dk-live-0123456789";

let dir: string;
let store: SecretStore;
const stops: Array<() => Promise<void>> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-mcp-api-"));
  store = SecretStore.open(join(dir, "secrets.json"), KEY);
  // The panel asks the CLI which connectors are installed; this one has "mercadona".
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\necho '{"modules":[{"id":"mercadona","displayName":"Mercadona","sourceKind":"private_api","category":"supermarket","credentials":[],"tools":[]}]}'\n`);
  chmodSync(cli, 0o755);
  writeFileSync(join(dir, "catalog.json"), JSON.stringify({ connectors: [{ id: "fuel", name: "Fuel", category: "other", status: "planned" }] }));
});

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  rmSync(dir, { recursive: true, force: true });
});

interface Client {
  readonly get: (path: string) => Promise<{ status: number; body: any }>;
  readonly send: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  readonly base: string;
  readonly cookie: string;
}

interface StartOptions {
  secrets?: boolean;
  statusFile?: string;
  cli?: string;
  mcpServersDir?: string;
  mcpTestDeps?: McpTestDeps;
  mcpTestLimits?: Partial<McpTestLimits>;
  mcpLogger?: { warn: (message: string, meta?: Record<string, unknown>) => void };
  /** No front door: no session and no CSRF token. */
  openAccess?: boolean;
}

async function start(options: StartOptions = {}): Promise<Client> {
  const { server, listen } = createPanel({
    ...(options.openAccess === true ? { openAccess: true } : { passphrase: PASSPHRASE }),
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli: options.cli ?? join(dir, "fake-pontix"), envFile: join(dir, "pontix.env"), statusFile: options.statusFile ?? join(dir, "status.json"), iconDir: join(dir, "icons") },
    ...(options.secrets === false ? {} : { secrets: store }),
    ...(options.mcpServersDir === undefined ? {} : { mcpServersDir: options.mcpServersDir }),
    ...(options.mcpTestDeps === undefined ? {} : { mcpTestDeps: options.mcpTestDeps }),
    ...(options.mcpTestLimits === undefined ? {} : { mcpTestLimits: options.mcpTestLimits }),
    ...(options.mcpLogger === undefined ? {} : { mcpLogger: options.mcpLogger }),
    updates: null,
    iconFetcher: null,
    port: 0,
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  stops.push(() => new Promise<void>((done) => server.close(() => done())));
  let cookie = "";
  let token = "";
  if (options.openAccess !== true) {
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: PASSPHRASE }),
    });
    cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    token = ((await login.json()) as { token: string }).token;
  }
  const send: Client["send"] = async (method, path, body, headers) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, "x-pontix-token": token, ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { base, cookie, send, get: (path) => send("GET", path) };
}

const DOKPLOY = {
  id: "dokploy",
  transport: "stdio",
  package: "@dokploy/mcp",
  version: "1.2.3",
  env: { DOKPLOY_URL: { value: "https://deploy.example.test" }, DOKPLOY_API_KEY: { secretValue: SECRET_VALUE } },
};

/** Starts a test and waits for it, as the page does: POST, then GET until it is done. Answers like the result. */
async function runTest(client: Client, id = "dokploy"): Promise<{ status: number; body: any }> {
  const started = await client.send("POST", `/api/mcp-servers/${id}/test`);
  if (started.status !== 202) return started;
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await client.get(`/api/mcp-servers/${id}/test`);
    if (result.body.state === "done") {
      const { state: _state, runId: _runId, startedAt: _startedAt, finishedAt: _finishedAt, ...outcome } = result.body;
      return { status: result.status, body: outcome };
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the test never finished");
}

const filed = () => JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")) as Record<string, any>;

describe("MCP servers API: routes", () => {
  it("parses the routes it owns and nothing else", () => {
    expect(parseMcpServersRoute("GET", "/api/mcp-servers")).toEqual({ action: "list" });
    expect(parseMcpServersRoute("POST", "/api/mcp-servers")).toEqual({ action: "add" });
    expect(parseMcpServersRoute("PUT", "/api/mcp-servers/dokploy")).toEqual({ action: "edit", id: "dokploy" });
    expect(parseMcpServersRoute("DELETE", "/api/mcp-servers/Bad%20Id")).toEqual({ action: "remove", id: "Bad Id" });
    expect(parseMcpServersRoute("PUT", "/api/mcp-servers/dokploy/enabled")).toEqual({ action: "enabled", id: "dokploy" });
    expect(parseMcpServersRoute("POST", "/api/mcp-servers/dokploy/test")).toEqual({ action: "test", id: "dokploy" });
    expect(parseMcpServersRoute("GET", "/api/mcp-servers/dokploy/test")).toEqual({ action: "result", id: "dokploy" });
    expect(parseMcpServersRoute("DELETE", "/api/mcp-servers/dokploy/test")).toBeUndefined();
    expect(parseMcpServersRoute("PUT", "/api/mcp-servers/dokploy/tools")).toEqual({ action: "tools", id: "dokploy" });
    expect(parseMcpServersRoute("POST", "/api/mcp-servers/dokploy/tools")).toBeUndefined();
    expect(parseMcpServersRoute("GET", "/api/mcp-servers/dokploy")).toBeUndefined();
    expect(parseMcpServersRoute("POST", "/api/mcp-servers/dokploy/enabled")).toBeUndefined();
    expect(parseMcpServersRoute("DELETE", "/api/mcp-servers/%E0%A4%A")).toBeUndefined();
    expect(parseMcpServersRoute("PUT", `/api/mcp-servers/${"a".repeat(81)}`)).toBeUndefined();
  });
});

describe("MCP servers API: front door", () => {
  it("refuses every route without a session", async () => {
    const { base } = await start();

    const routes: Array<[string, string]> = [["GET", "/api/mcp-servers"], ["POST", "/api/mcp-servers"], ["PUT", "/api/mcp-servers/dokploy"], ["DELETE", "/api/mcp-servers/dokploy"], ["PUT", "/api/mcp-servers/dokploy/enabled"], ["POST", "/api/mcp-servers/dokploy/test"], ["PUT", "/api/mcp-servers/dokploy/tools"]];
    for (const [method, path] of routes) {
      const response = await fetch(`${base}${path}`, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });

  it("refuses a write without the CSRF header, and still lists", async () => {
    const client = await start();

    const refused = await client.send("POST", "/api/mcp-servers", DOKPLOY, { "x-pontix-token": "wrong" });
    const refusedDelete = await client.send("DELETE", "/api/mcp-servers/dokploy", undefined, { "x-pontix-token": "wrong" });

    expect(refused.status).toBe(403);
    expect(refusedDelete.status).toBe(403);
    expect((await client.get("/api/mcp-servers")).status).toBe(200);
    expect(store.fieldsFor(mcpSecretModule("dokploy"))).toEqual([]);
  });
});

describe("MCP servers API: add", () => {
  it("validates, keeps the secret in the store and only a reference in the file, and starts off", async () => {
    const client = await start();

    const added = await client.send("POST", "/api/mcp-servers", DOKPLOY);

    expect(added.status).toBe(201);
    expect(added.body.server).toMatchObject({ id: "dokploy", enabled: false, transport: "stdio", package: "@dokploy/mcp", version: "1.2.3" });
    expect(store.get(mcpSecretModule("dokploy"), "DOKPLOY_API_KEY")).toBe(SECRET_VALUE);
    expect(filed().mcpServers.dokploy.env).toEqual({
      DOKPLOY_URL: { value: "https://deploy.example.test" },
      DOKPLOY_API_KEY: { secret: "mcp.dokploy.DOKPLOY_API_KEY" },
    });
    expect(readFileSync(join(dir, "panel.json"), "utf8")).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(added.body)).not.toContain(SECRET_VALUE);
  });

  it("refuses an id that is a connector's, in the catalogue, or the reserved pontix", async () => {
    const client = await start();

    const connector = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "fuel" });
    const installed = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "mercadona" });
    const reserved = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "pontix" });

    expect(connector).toMatchObject({ status: 409, body: { error: "id_taken_by_connector" } });
    expect(installed).toMatchObject({ status: 409, body: { error: "id_taken_by_connector" } });
    expect(reserved).toMatchObject({ status: 400, body: { error: "invalid_server" } });
    expect(store.modules()).toEqual([]);
  });

  it("refuses to guess when the installed connectors cannot be read", async () => {
    const client = await start({ cli: join(dir, "no-such-cli") });

    const refused = await client.send("POST", "/api/mcp-servers", DOKPLOY);

    expect(refused).toMatchObject({ status: 503, body: { error: "connectors_unknown" } });
    expect(store.modules()).toEqual([]);
  });

  it("refuses a range or a tag instead of a version, and stores nothing", async () => {
    const client = await start();

    const refused = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, version: "latest" });

    expect(refused).toMatchObject({ status: 400, body: { error: "invalid_server" } });
    expect(store.modules()).toEqual([]);
  });

  it("refuses a second server with the same id, and one that would replace a broken entry", async () => {
    writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: [], mcpServers: { loose: { transport: "ftp" } } }));
    const client = await start();

    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    const again = await client.send("POST", "/api/mcp-servers", DOKPLOY);
    const broken = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "loose" });

    expect(again).toMatchObject({ status: 409, body: { error: "already_exists" } });
    expect(broken).toMatchObject({ status: 409, body: { error: "already_exists" } });
  });

  it("refuses to enable, to pick tools or to consent while adding", async () => {
    const client = await start();

    const refused = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, enabled: true });

    expect(refused).toMatchObject({ status: 400, body: { error: "unknown_field" } });
  });

  it("refuses a secret when the panel has nowhere to keep it, and writes nothing", async () => {
    const client = await start({ secrets: false });

    const refused = await client.send("POST", "/api/mcp-servers", DOKPLOY);
    const plain = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, env: { DOKPLOY_URL: { value: "https://x.example.test" } } });

    expect(refused).toMatchObject({ status: 501, body: { error: "no_credential_store" } });
    expect(plain.status).toBe(201);
    expect(Object.keys(filed().mcpServers)).toEqual(["dokploy"]);
  });

  it("puts the store back when the file cannot be written", async () => {
    writeFileSync(join(dir, "panel.json"), "{ not json");
    const client = await start();

    const refused = await client.send("POST", "/api/mcp-servers", DOKPLOY);

    expect(refused).toMatchObject({ status: 409, body: { error: "config_unreadable" } });
    expect(store.fieldsFor(mcpSecretModule("dokploy"))).toEqual([]);
  });

  it("refuses a secret whose name the store cannot hold", async () => {
    const client = await start();

    const refused = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, env: { "_UNDERSCORE_FIRST": { secretValue: "x" } } });

    expect(refused).toMatchObject({ status: 400, body: { error: "bad_secret_name" } });
    expect(store.modules()).toEqual([]);
  });

  it("keeps the other keys of panel.json", async () => {
    writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: ["fuel"], futureKey: { a: 1 } }));
    const client = await start();

    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    expect(filed()).toMatchObject({ enabled: ["fuel"], futureKey: { a: 1 } });
  });
});

describe("MCP servers API: list", () => {
  it("never returns a secret value, only whether each is set", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    store.forget(mcpSecretModule("dokploy"), "DOKPLOY_API_KEY");
    await client.send("PUT", "/api/mcp-servers/dokploy", { env: { DOKPLOY_API_KEY: { secretValue: SECRET_VALUE } } });

    const listed = await client.get("/api/mcp-servers");

    expect(listed.body.canStore).toBe(true);
    expect(listed.body.servers[0].env).toEqual({
      DOKPLOY_URL: { kind: "value", value: "https://deploy.example.test" },
      DOKPLOY_API_KEY: { kind: "secret", set: true },
    });
    expect(JSON.stringify(listed.body)).not.toContain(SECRET_VALUE);
  });

  it("says when a referenced secret is not set", async () => {
    writeFileSync(
      join(dir, "panel.json"),
      JSON.stringify({ enabled: [], mcpServers: { dokploy: { transport: "stdio", package: "@dokploy/mcp", version: "1.2.3", env: { KEY: { secret: "mcp.dokploy.KEY" } } } } }),
    );
    const client = await start();

    const listed = await client.get("/api/mcp-servers");

    expect(listed.body.servers[0].env.KEY).toEqual({ kind: "secret", set: false });
  });

  it("shows an OAuth server's sign-in as set or not, and never its tokens", async () => {
    const oauthServer = {
      transport: "http",
      url: "https://mcp.example.test/mcp",
      headers: {},
      oauth: { scope: "read", clientId: "client-1", clientSecret: { secret: "mcp.notes.oauth_client_secret" } },
    };
    writeFileSync(join(dir, "panel.json"), JSON.stringify({ enabled: [], mcpServers: { notes: oauthServer } }));
    const client = await start();

    const before = await client.get("/api/mcp-servers");
    expect(before.body.servers[0].oauth).toEqual({ scope: "read", clientId: "client-1", clientSecret: { kind: "secret", set: false }, signedIn: false });

    store.set(mcpSecretModule("notes"), "oauth_tokens", JSON.stringify({ access_token: "access-abc", refresh_token: SECRET_VALUE }));
    store.set(mcpSecretModule("notes"), "oauth_client_secret", "shh-client");
    const after = await client.get("/api/mcp-servers");
    expect(after.body.servers[0].oauth).toEqual({ scope: "read", clientId: "client-1", clientSecret: { kind: "secret", set: true }, signedIn: true });
    const text = JSON.stringify(after.body);
    expect(text).not.toContain("access-abc");
    expect(text).not.toContain(SECRET_VALUE);
    expect(text).not.toContain("shh-client");
  });

  it("merges what the runtime reported, and lists entries that failed to parse with their reason", async () => {
    const statusFile = join(dir, "status.json");
    writeFileSync(
      join(dir, "panel.json"),
      JSON.stringify({
        enabled: [],
        mcpServers: {
          dokploy: { transport: "stdio", package: "@dokploy/mcp", version: "1.2.3" },
          loose: { transport: "stdio", package: "@dokploy/mcp", version: "latest" },
        },
      }),
    );
    writeFileSync(
      statusFile,
      JSON.stringify({
        pid: process.pid,
        events: [],
        mcpServers: [
          { id: "dokploy", state: "ready", tools: ["dokploy_project_all", "dokploy_x"], needsConsent: ["application-deploy"], listing: "late", problem: "slow", extra: "ignored" },
          { id: "stranger", state: "ready", tools: [], needsConsent: [] },
        ],
      }),
    );
    const client = await start({ statusFile });

    const listed = await client.get("/api/mcp-servers");

    expect(listed.body.runtime).toEqual({ reported: true, running: true });
    expect(listed.body.servers).toHaveLength(1);
    expect(listed.body.servers[0].status).toEqual({
      state: "ready",
      problem: "slow",
      listing: "late",
      tools: ["dokploy_project_all", "dokploy_x"],
      toolCount: 2,
      needsConsent: ["application-deploy"],
    });
    expect(listed.body.invalid).toEqual([{ id: "loose", reason: expect.stringContaining("exact semver") }]);
  });

  it("answers with nothing when no server is configured and none has reported", async () => {
    const client = await start();

    const listed = await client.get("/api/mcp-servers");

    expect(listed).toMatchObject({ status: 200, body: { servers: [], invalid: [], runtime: { reported: false } } });
  });
});

describe("MCP servers API: edit", () => {
  const body = { ...DOKPLOY, env: { ...DOKPLOY.env, OTHER: { secretValue: "other-secret" } } };

  it("replaces a secret that is given, keeps one that is left out and removes one that is cleared", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", body);

    await client.send("PUT", "/api/mcp-servers/dokploy", { env: { DOKPLOY_API_KEY: { secretValue: "rotated" } } });
    expect(store.get(mcpSecretModule("dokploy"), "DOKPLOY_API_KEY")).toBe("rotated");
    expect(store.get(mcpSecretModule("dokploy"), "OTHER")).toBe("other-secret");

    const cleared = await client.send("PUT", "/api/mcp-servers/dokploy", { env: { OTHER: null } });

    expect(cleared.status).toBe(200);
    expect(store.fieldsFor(mcpSecretModule("dokploy"))).toEqual(["DOKPLOY_API_KEY"]);
    expect(Object.keys(filed().mcpServers.dokploy.env).sort()).toEqual(["DOKPLOY_API_KEY", "DOKPLOY_URL"]);
  });

  it("forgets a secret that becomes a plain value", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", body);

    await client.send("PUT", "/api/mcp-servers/dokploy", { env: { OTHER: { value: "in the clear" } } });

    expect(store.fieldsFor(mcpSecretModule("dokploy"))).toEqual(["DOKPLOY_API_KEY"]);
    expect(filed().mcpServers.dokploy.env.OTHER).toEqual({ value: "in the clear" });
  });

  it("drops the pin when the version changes, and keeps it when a new one comes with it", async () => {
    const client = await start();
    const pin = `sha512-${"A".repeat(86)}==`;
    await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, integrity: pin });

    await client.send("PUT", "/api/mcp-servers/dokploy", { limits: { requestsPerMinute: 5 } });
    expect(filed().mcpServers.dokploy.integrity).toBe(pin);

    await client.send("PUT", "/api/mcp-servers/dokploy", { version: "1.2.4" });
    expect(filed().mcpServers.dokploy).toMatchObject({ version: "1.2.4" });
    expect(filed().mcpServers.dokploy.integrity).toBeUndefined();

    const repinned = `sha512-${"B".repeat(86)}==`;
    await client.send("PUT", "/api/mcp-servers/dokploy", { version: "1.2.5", integrity: repinned });
    expect(filed().mcpServers.dokploy).toMatchObject({ version: "1.2.5", integrity: repinned });
  });

  it("refuses a range, a change of transport, a field of the other transport and the fields that have their own route", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const range = await client.send("PUT", "/api/mcp-servers/dokploy", { version: "^1.2.3" });
    const transport = await client.send("PUT", "/api/mcp-servers/dokploy", { transport: "http" });
    const headers = await client.send("PUT", "/api/mcp-servers/dokploy", { headers: { A: { value: "b" } } });
    const enabled = await client.send("PUT", "/api/mcp-servers/dokploy", { enabled: true });

    expect(range).toMatchObject({ status: 400, body: { error: "invalid_server" } });
    expect(transport).toMatchObject({ status: 400, body: { error: "transport_fixed" } });
    expect(headers).toMatchObject({ status: 400, body: { error: "unknown_field" } });
    expect(enabled).toMatchObject({ status: 400, body: { error: "unknown_field" } });
    expect(filed().mcpServers.dokploy.version).toBe("1.2.3");
  });

  it("refuses an empty secret, which would look configured and be useless", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const refused = await client.send("PUT", "/api/mcp-servers/dokploy", { env: { DOKPLOY_API_KEY: { secretValue: "" } } });

    expect(refused).toMatchObject({ status: 400, body: { error: "bad_env" } });
    expect(store.get(mcpSecretModule("dokploy"), "DOKPLOY_API_KEY")).toBe(SECRET_VALUE);
  });

  it("restores the secret it replaced when the config is refused", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const refused = await client.send("PUT", "/api/mcp-servers/dokploy", { version: "latest", env: { DOKPLOY_API_KEY: { secretValue: "rotated" } } });

    expect(refused.status).toBe(400);
    expect(store.get(mcpSecretModule("dokploy"), "DOKPLOY_API_KEY")).toBe(SECRET_VALUE);
  });

  it("answers 404 for a server it does not know", async () => {
    const client = await start();

    expect((await client.send("PUT", "/api/mcp-servers/ghost", { version: "1.0.0" })).status).toBe(404);
  });
});

describe("MCP servers API: enabled", () => {
  it("switches a server on and off and keeps everything else", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const on = await client.send("PUT", "/api/mcp-servers/dokploy/enabled", { enabled: true });
    expect(on.body.server.enabled).toBe(true);
    expect(filed().mcpServers.dokploy).toMatchObject({ enabled: true, version: "1.2.3" });

    await client.send("PUT", "/api/mcp-servers/dokploy/enabled", { enabled: false });
    expect(filed().mcpServers.dokploy.enabled).toBe(false);
  });

  it("refuses anything but a boolean and an unknown server", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    expect((await client.send("PUT", "/api/mcp-servers/dokploy/enabled", { enabled: "yes" })).status).toBe(400);
    expect((await client.send("PUT", "/api/mcp-servers/ghost/enabled", { enabled: true })).status).toBe(404);
  });
});

describe("MCP servers API: remove", () => {
  it("removes the entry and every secret stored for it, and leaves the others", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "second" });

    const removed = await client.send("DELETE", "/api/mcp-servers/dokploy");

    expect(removed).toMatchObject({ status: 200, body: { removed: "dokploy" } });
    expect(Object.keys(filed().mcpServers)).toEqual(["second"]);
    expect(store.fieldsFor(mcpSecretModule("dokploy"))).toEqual([]);
    expect(store.fieldsFor(mcpSecretModule("second"))).toEqual(["DOKPLOY_API_KEY"]);
  });

  it("removes an entry that failed to parse, which nothing else can", async () => {
    writeFileSync(
      join(dir, "panel.json"),
      JSON.stringify({ enabled: ["fuel"], mcpServers: { Loose_Entry: { transport: "ftp" }, dokploy: { transport: "stdio", package: "@dokploy/mcp", version: "1.2.3" } } }),
    );
    const client = await start();
    expect((await client.get("/api/mcp-servers")).body.invalid).toEqual([{ id: "Loose_Entry", reason: expect.any(String) }]);

    const removed = await client.send("DELETE", "/api/mcp-servers/Loose_Entry");

    expect(removed.status).toBe(200);
    expect(Object.keys(filed().mcpServers)).toEqual(["dokploy"]);
    expect((await client.get("/api/mcp-servers")).body.invalid).toEqual([]);
    expect(filed().enabled).toEqual(["fuel"]);
  });

  it("answers 404 when there is nothing by that id, and 409 when panel.json cannot be read", async () => {
    const client = await start();
    expect((await client.send("DELETE", "/api/mcp-servers/ghost")).status).toBe(404);

    writeFileSync(join(dir, "panel.json"), "{ not json");
    expect((await client.send("DELETE", "/api/mcp-servers/ghost")).status).toBe(409);
  });
});

describe("MCP servers and the connector credential list", () => {
  it("does not show a server's secrets among the connectors", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    store.set("fuel", "token", "t");

    const modules = await client.get("/api/modules");

    expect(modules.status).toBe(200);
    expect(JSON.stringify(modules.body)).not.toContain("mcp.");
    expect(JSON.stringify(modules.body)).not.toContain(SECRET_VALUE);
  });
});

const OBSERVED = `sha512-${"C".repeat(86)}==`;

const READ_TOOL = {
  name: "project-all",
  description: "List every project.",
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
};
const WRITE_TOOL = {
  name: "application-deploy",
  title: "Deploy",
  description: "Deploy an application.",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
  annotations: { readOnlyHint: false },
};
const SAFE_WRITE_TOOL = {
  name: "project-create",
  description: "Create a project.",
  inputSchema: { type: "object" },
  annotations: { destructiveHint: false },
};
const UNANNOTATED_TOOL = { name: "mystery", inputSchema: { type: "object" } };

interface Fakes {
  readonly deps: McpTestDeps;
  readonly installs: Array<Record<string, unknown>>;
  readonly launches: Array<{ request: Record<string, any>; secret: string | undefined }>;
  readonly closed: () => number;
  readonly release: () => void;
}

/** Fakes for the three things a test uses, so no npm runs and no child starts. */
function fakes(behaviour: { onLaunch?: (request: { logger: { warn: (m: string, meta?: Record<string, unknown>) => void } }) => void; install?: () => Promise<never>; client?: Partial<TestClient>; tools?: unknown[]; hold?: boolean } = {}): Fakes {
  const installs: Array<Record<string, unknown>> = [];
  const launches: Array<{ request: Record<string, any>; secret: string | undefined }> = [];
  let closed = 0;
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const deps: McpTestDeps = {
    install: async (request, options) => {
      installs.push({ ...request, rootDir: options.rootDir, timeoutMs: options.timeoutMs });
      if (behaviour.install !== undefined) return behaviour.install();
      if (behaviour.hold === true) await gate;
      return { dir: "/x", entry: "/x/bin.js", command: "node", args: ["/x/bin.js"], integrity: OBSERVED, reused: false };
    },
    prepareLaunch: async (request) => {
      behaviour.onLaunch?.(request);
      launches.push({ request: request as unknown as Record<string, any>, secret: await request.resolveSecret("mcp.dokploy.DOKPLOY_API_KEY") });
      return { makeTransport: () => { throw new Error("fake: no transport"); }, secrets: [SECRET_VALUE] };
    },
    prepareHttp: async () => ({ makeTransport: () => { throw new Error("fake: no transport"); }, secrets: [] }),
    scrub: scrubSecrets,
    isOwnError: (error): error is Error & { readonly kind: string } => error instanceof McpInstallError || error instanceof McpLaunchError,
    createClient: () => ({
      connect: async () => ({ name: "dokploy-mcp", version: "9.9.9" }),
      listTools: async () => (behaviour.tools ?? [READ_TOOL, WRITE_TOOL]) as never,
      close: async () => {
        closed += 1;
      },
      ...behaviour.client,
    }),
  };
  return { deps, installs, launches, closed: () => closed, release };
}

describe("MCP servers API: test connection", () => {
  const withServer = async (extra: Partial<StartOptions>, server: Record<string, unknown> = DOKPLOY) => {
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), ...extra });
    await client.send("POST", "/api/mcp-servers", server);
    return client;
  };

  it("installs, launches with the stored secret, lists the tools and closes, and classifies each tool", async () => {
    const fake = fakes({ tools: [READ_TOOL, WRITE_TOOL, SAFE_WRITE_TOOL, UNANNOTATED_TOOL] });
    const client = await withServer({ mcpTestDeps: fake.deps });
    const before = readFileSync(join(dir, "panel.json"), "utf8");

    const tested = await runTest(client);

    expect(tested.status).toBe(200);
    expect(tested.body).toMatchObject({ ok: true, server: { name: "dokploy-mcp", version: "9.9.9" }, toolCount: 4, integrity: { pinned: null, observed: OBSERVED } });
    const byName = Object.fromEntries(tested.body.tools.map((tool: any) => [tool.name, tool]));
    expect(byName["project-all"]).toMatchObject({ access: "read-only", destructive: false, enabled: true, consented: false, annotations: { readOnlyHint: true } });
    expect(byName["application-deploy"]).toMatchObject({ access: "writes", destructive: true, enabled: false, title: "Deploy" });
    expect(byName["project-create"]).toMatchObject({ access: "writes", destructive: false });
    expect(byName["mystery"]).toMatchObject({ access: "writes", destructive: true, annotations: {} });
    expect(byName["application-deploy"].fingerprint).toBe(toolFingerprint(WRITE_TOOL));
    expect(byName["application-deploy"].inputSchema).toEqual(WRITE_TOOL.inputSchema);
    // Installed where serve installs, from the exact version, with no pin to check.
    expect(fake.installs).toEqual([
      { serverId: "dokploy", package: "@dokploy/mcp", version: "1.2.3", rootDir: join(dir, "mcp-servers"), timeoutMs: expect.any(Number) },
    ]);
    expect(fake.launches[0]?.secret).toBe(SECRET_VALUE);
    expect(fake.closed()).toBe(1);
    // Testing observes; it never pins and never touches the file.
    expect(readFileSync(join(dir, "panel.json"), "utf8")).toBe(before);
    expect(JSON.stringify(tested.body)).not.toContain(SECRET_VALUE);
  });

  it("hands the pin to the installer and reports it", async () => {
    const fake = fakes();
    const client = await withServer({ mcpTestDeps: fake.deps }, { ...DOKPLOY, integrity: OBSERVED });

    const tested = await runTest(client);

    expect(fake.installs[0]).toMatchObject({ integrity: OBSERVED });
    expect(tested.body.integrity).toEqual({ pinned: OBSERVED, observed: OBSERVED });
  });

  it("shows a write tool as consented only while the stored fingerprint matches", async () => {
    const fake = fakes();
    const client = await withServer({ mcpTestDeps: fake.deps });
    const consent = { confirmedAt: "2026-12-14T10:00:00.000Z", annotations: { readOnlyHint: false } };
    writeFileSync(
      join(dir, "panel.json"),
      JSON.stringify({
        enabled: [],
        mcpServers: {
          dokploy: {
            ...filed().mcpServers.dokploy,
            tools: { "application-deploy": true },
            writeConsent: { "application-deploy": { ...consent, fingerprint: toolFingerprint(WRITE_TOOL) } },
          },
        },
      }),
    );

    const matching = await runTest(client);
    expect(matching.body.tools.find((tool: any) => tool.name === "application-deploy")).toMatchObject({ enabled: true, consented: true });

    const stale = JSON.parse(readFileSync(join(dir, "panel.json"), "utf8"));
    stale.mcpServers.dokploy.writeConsent["application-deploy"].fingerprint = `sha256-${"0".repeat(64)}`;
    writeFileSync(join(dir, "panel.json"), JSON.stringify(stale));
    const changed = await runTest(client);
    expect(changed.body.tools.find((tool: any) => tool.name === "application-deploy")).toMatchObject({ enabled: true, consented: false });
  });

  it("answers with the install's own code and message, and still closes", async () => {
    const fake = fakes({ install: () => Promise.reject(new McpInstallError("integrity_mismatch", "does not match the pinned integrity")) });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await runTest(client);

    expect(tested).toMatchObject({ status: 200, body: { ok: false, error: { code: "integrity_mismatch", message: "does not match the pinned integrity" } } });
    expect(JSON.stringify(tested.body)).not.toContain("    at ");
  });

  it("maps a PontixError from the upstream to its code", async () => {
    const fake = fakes({ client: { connect: () => Promise.reject(new PontixError("auth_failed", "The server refused the credentials.")) } });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await runTest(client);

    expect(tested.body).toEqual({ ok: false, error: { code: "auth_failed", message: "The server refused the credentials." } });
    expect(fake.closed()).toBe(1);
  });

  it("reports an unexpected error by its name only, never its text or stack", async () => {
    const fake = fakes({ client: { listTools: () => Promise.reject(new Error(`boom with ${SECRET_VALUE} at /secret/path`)) } });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await runTest(client);

    expect(tested.body).toEqual({ ok: false, error: { code: "test_failed", message: "The test could not be completed." } });
  });

  it("gives up on a server that never answers, and closes it", async () => {
    const fake = fakes({ client: { connect: () => new Promise(() => undefined) } });
    const client = await withServer({ mcpTestDeps: fake.deps, mcpTestLimits: { sessionTimeoutMs: 30 } });

    const tested = await runTest(client);

    expect(tested.body).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(fake.closed()).toBe(1);
  });

  it("does not wait for a close that never finishes", async () => {
    const fake = fakes({ client: { close: () => new Promise(() => undefined), connect: () => Promise.reject(new PontixError("upstream_unavailable", "down")) } });
    const client = await withServer({ mcpTestDeps: fake.deps, mcpTestLimits: { closeTimeoutMs: 20 } });

    const tested = await runTest(client);

    expect(tested.body.error.code).toBe("upstream_unavailable");
  });

  it("answers at once, joins a test that is running, and keeps the result for a later read", async () => {
    const fake = fakes({ hold: true });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const first = await client.send("POST", "/api/mcp-servers/dokploy/test");
    await vi.waitFor(() => expect(fake.installs).toHaveLength(1));
    const second = await client.send("POST", "/api/mcp-servers/dokploy/test");
    const running = await client.get("/api/mcp-servers/dokploy/test");

    expect(first).toMatchObject({ status: 202, body: { state: "running" } });
    expect(second.body.runId).toBe(first.body.runId);
    expect(running).toMatchObject({ status: 200, body: { state: "running", runId: first.body.runId } });
    expect(fake.installs).toHaveLength(1);

    fake.release();
    await vi.waitFor(async () => expect((await client.get("/api/mcp-servers/dokploy/test")).body.state).toBe("done"));
    const done = await client.get("/api/mcp-servers/dokploy/test");
    expect(done.body).toMatchObject({ state: "done", runId: first.body.runId, ok: true, toolCount: 2, finishedAt: expect.any(Number) });
    // Nobody was waiting when it finished, and the result is still there; a new test is a new run.
    const again = await client.send("POST", "/api/mcp-servers/dokploy/test");
    expect(again.body.runId).not.toBe(first.body.runId);
  });

  it("starts a new run instead of joining one that tests a version the owner has since changed", async () => {
    const fake = fakes({ hold: true });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const first = await client.send("POST", "/api/mcp-servers/dokploy/test");
    await vi.waitFor(() => expect(fake.installs).toHaveLength(1));
    expect((await client.send("PUT", "/api/mcp-servers/dokploy", { version: "9.9.9" })).status).toBe(200);
    const second = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(second.status).toBe(202);
    expect(second.body.runId).not.toBe(first.body.runId);
    expect(await client.get("/api/mcp-servers/dokploy/test")).toMatchObject({
      status: 200,
      body: { state: "running", runId: second.body.runId },
    });
    fake.release();
  });

  it("has no result for a server never tested, or tested before it changed, or removed", async () => {
    const fake = fakes();
    const client = await withServer({ mcpTestDeps: fake.deps });

    expect((await client.get("/api/mcp-servers/dokploy/test")).status).toBe(404);
    await runTest(client);
    expect((await client.get("/api/mcp-servers/dokploy/test")).body.state).toBe("done");
    await client.send("PUT", "/api/mcp-servers/dokploy", { version: "1.2.4" });
    expect(await client.get("/api/mcp-servers/dokploy/test")).toMatchObject({ status: 404, body: { error: "no_test" } });
    expect((await client.get("/api/mcp-servers/ghost/test")).status).toBe(404);
  });

  it("answers 404 for an unknown server and 501 with no place to install", async () => {
    const fake = fakes();
    const client = await withServer({ mcpTestDeps: fake.deps });
    const bare = await start({ mcpTestDeps: fake.deps });
    await bare.send("POST", "/api/mcp-servers", DOKPLOY);

    expect((await client.send("POST", "/api/mcp-servers/ghost/test")).status).toBe(404);
    expect(await bare.send("POST", "/api/mcp-servers/dokploy/test")).toMatchObject({ status: 501, body: { error: "no_data_dir" } });
    expect(fake.installs).toEqual([]);
  });

  it("finds the install directory by the runtime's own rule", () => {
    for (const env of [{}, { PONTIX_DATA_DIR: "/data" }, { PONTIX_DATA_DIR: "/data", PONTIX_MCP_SERVERS_DIR: "/elsewhere" }, { PONTIX_DATA_DIR: "" }]) {
      expect(mcpServersRoot(env)).toBe(mcpServersDir(env));
    }
  });
});

describe("MCP servers API: test connection of a remote server", () => {
  const TOKEN = "tok-remote-9f3a7c1e5b2d";
  const upstreams: Upstream[] = [];
  const upstream = async (options?: UpstreamOptions) => {
    const started = await startUpstream(options);
    upstreams.push(started);
    return started;
  };
  afterEach(async () => {
    await Promise.all(upstreams.splice(0).map((started) => started.close()));
  });

  /** No data directory, no injected deps: a remote test needs neither, and runs on the real runtime. */
  const withRemote = async (url: string, headers: Record<string, unknown> = { Authorization: { secretValue: TOKEN, prefix: "Bearer " } }) => {
    const client = await start();
    const added = await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url, headers });
    expect(added.status).toBe(201);
    return client;
  };

  it("connects with the stored header secret, lists the tools and never says the secret", async () => {
    const remote = await upstream({ requireAuthorization: `Bearer ${TOKEN}` });
    const client = await withRemote(remote.url);

    const tested = await runTest(client, "remote");

    expect(tested.status).toBe(200);
    expect(tested.body).toMatchObject({ ok: true, server: { name: "panel-fixture", version: "1.0.0" }, toolCount: 2 });
    // Nothing to pin for a remote server.
    expect(tested.body).not.toHaveProperty("integrity");
    const byName = Object.fromEntries(tested.body.tools.map((tool: any) => [tool.name, tool]));
    expect(byName["read"]).toMatchObject({ access: "read-only", enabled: true });
    expect(byName["write"]).toMatchObject({ access: "writes", enabled: false, consented: false });
    expect(remote.received.length).toBeGreaterThan(0);
    for (const request of remote.received) expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(tested.body)).not.toContain(TOKEN);
  });

  it("does not need a data directory, which only a stdio server does", async () => {
    const remote = await upstream();
    const client = await withRemote(remote.url, {});
    const remoteTest = await runTest(client, "remote");
    expect(remoteTest.body).toMatchObject({ ok: true });

    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    const stdioTest = await client.send("POST", "/api/mcp-servers/dokploy/test");
    expect(stdioTest).toMatchObject({ status: 501, body: { error: "no_data_dir" } });
  });

  it("answers missing_secret naming the header and the key, and sends nothing", async () => {
    const remote = await upstream();
    const client = await withRemote(remote.url);
    store.forget(mcpSecretModule("remote"), "Authorization");

    const tested = await runTest(client, "remote");

    expect(tested.body).toEqual({
      ok: false,
      error: { code: "missing_secret", message: 'The secret "mcp.remote.Authorization" for the Authorization header is not set.' },
    });
    expect(remote.received).toEqual([]);
  });

  it("answers invalid_header for a secret that cannot be a header value, without quoting it", async () => {
    const remote = await upstream();
    const client = await withRemote(remote.url, { Authorization: { secretValue: "line1\nsecret-tail-1234" } });

    const tested = await runTest(client, "remote");

    expect(tested.body).toMatchObject({ ok: false, error: { code: "invalid_header" } });
    expect(JSON.stringify(tested.body)).not.toContain("secret-tail-1234");
    expect(remote.received).toEqual([]);
  });

  it("refuses a redirect as upstream_changed and sends neither a request nor the token to where it points", async () => {
    const elsewhere = await upstream();
    const redirecting = await upstream({ redirectTo: `${elsewhere.origin}/steal?x=1` });
    const client = await withRemote(redirecting.url);

    const tested = await runTest(client, "remote");

    expect(tested.body).toMatchObject({ ok: false, error: { code: "upstream_changed" } });
    expect(tested.body.error.message).toContain(elsewhere.origin);
    expect(tested.body.error.message).not.toContain("/steal");
    expect(JSON.stringify(tested.body)).not.toContain(TOKEN);
    expect(elsewhere.received).toEqual([]);
  });

  it("answers auth_failed for a 401, without the token", async () => {
    const remote = await upstream({ requireAuthorization: "Bearer something-else" });
    const client = await withRemote(remote.url);

    const tested = await runTest(client, "remote");

    expect(tested.body).toMatchObject({ ok: false, error: { code: "auth_failed" } });
    expect(JSON.stringify(tested.body)).not.toContain(TOKEN);
  });

  it("reads the secret as it is stored when the test starts, so a rotated token is used", async () => {
    const remote = await upstream({ requireAuthorization: "Bearer rotated-token" });
    const client = await withRemote(remote.url);
    expect((await runTest(client, "remote")).body).toMatchObject({ ok: false, error: { code: "auth_failed" } });

    store.set(mcpSecretModule("remote"), "Authorization", "rotated-token");

    expect((await runTest(client, "remote")).body).toMatchObject({ ok: true });
  });

  it("keeps a test to its url: after the url changes the old test is gone and tools are checked against the new one", async () => {
    const first = await upstream();
    const second = await upstream();
    const client = await withRemote(first.url, {});
    expect((await runTest(client, "remote")).body.ok).toBe(true);
    const stale = `sha256-${"0".repeat(64)}`;

    // Against the test of this url, a fingerprint that is not the one shown is refused.
    const refused = await client.send("PUT", "/api/mcp-servers/remote/tools", { tools: { write: true }, consent: { write: { fingerprint: stale } } });
    expect(refused).toMatchObject({ status: 409, body: { error: "stale_fingerprint" } });

    await client.send("PUT", "/api/mcp-servers/remote", { url: second.url });
    expect(await client.get("/api/mcp-servers/remote/test")).toMatchObject({ status: 404, body: { error: "no_test" } });
    // With no test of the new url to check against, the page's word is taken (the running server decides what is served).
    const unchecked = await client.send("PUT", "/api/mcp-servers/remote/tools", {
      tools: { write: true },
      consent: { write: { fingerprint: stale, annotations: {} } },
    });
    expect(unchecked.status).toBe(200);
  });

  it("stores a hyphenated header's secret under its name with `-` read as `_`, and sends it under the real name", async () => {
    const remote = await upstream({ requireHeader: { name: "x-api-key", value: TOKEN } });
    const client = await withRemote(remote.url, { "X-Api-Key": { secretValue: TOKEN } });

    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual(["X_Api_Key"]);
    expect(filed()["mcpServers"]["remote"].headers).toEqual({ "X-Api-Key": { secret: "mcp.remote.X_Api_Key" } });
    const listed = await client.get("/api/mcp-servers");
    expect(listed.body.servers[0].headers).toEqual({ "X-Api-Key": { kind: "secret", set: true } });
    expect(JSON.stringify(listed.body)).not.toContain(TOKEN);

    expect((await runTest(client, "remote")).body).toMatchObject({ ok: true });
    expect(remote.received.some((request) => request.headers["x-api-key"] === TOKEN)).toBe(true);
  });

  it("replaces and removes a hyphenated header's secret under the same store name", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": { secretValue: "one" } } });

    await client.send("PUT", "/api/mcp-servers/remote", { headers: { "X-Api-Key": { secretValue: "two" } } });
    expect(store.get(mcpSecretModule("remote"), "X_Api_Key")).toBe("two");

    const removed = await client.send("PUT", "/api/mcp-servers/remote", { headers: { "X-Api-Key": null } });
    expect(removed.status).toBe(200);
    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual([]);
  });

  it("forgets a hyphenated header's mapped secret when it becomes a plain value", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": { secretValue: TOKEN } } });

    const edited = await client.send("PUT", "/api/mcp-servers/remote", { headers: { "X-Api-Key": { value: "public" } } });

    expect(edited.status).toBe(200);
    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual([]);
    expect(filed()["mcpServers"]["remote"].headers).toEqual({ "X-Api-Key": { value: "public" } });
  });

  it("keeps the new secret when one request removes a header and sets another that maps to the same store name", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": { secretValue: "one" } } });

    const renamed = await client.send("PUT", "/api/mcp-servers/remote", { headers: { "X-Api-Key": null, X_Api_Key: { secretValue: "two" } } });

    expect(renamed.status).toBe(200);
    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual(["X_Api_Key"]);
    expect(store.get(mcpSecretModule("remote"), "X_Api_Key")).toBe("two");
    expect(filed()["mcpServers"]["remote"].headers).toEqual({ X_Api_Key: { secret: "mcp.remote.X_Api_Key" } });
  });

  it("refuses two headers that would share one stored secret, and stores nothing", async () => {
    const client = await start();

    const added = await client.send("POST", "/api/mcp-servers", {
      id: "remote",
      transport: "http",
      url: "https://mcp.example.test/mcp",
      headers: { "X-Api-Key": { secretValue: TOKEN }, X_Api_Key: { secretValue: "other-secret-value" } },
    });

    expect(added).toMatchObject({ status: 400, body: { error: "invalid_server" } });
    expect(JSON.stringify(added.body)).not.toContain(TOKEN);
    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual([]);
    expect(existsSync(join(dir, "panel.json")) ? Object.keys(filed()["mcpServers"] ?? {}) : []).toEqual([]);

    // The same collision against a header the server already has.
    await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": { secretValue: TOKEN } } });
    const edited = await client.send("PUT", "/api/mcp-servers/remote", { headers: { X_Api_Key: { secretValue: "other-secret-value" } } });
    expect(edited).toMatchObject({ status: 400, body: { error: "invalid_server" } });
    expect(store.get(mcpSecretModule("remote"), "X_Api_Key")).toBe(TOKEN);
  });

  it("refuses to store a secret under a header name that still does not fit the store, and stores nothing", async () => {
    const client = await start();

    const added = await client.send("POST", "/api/mcp-servers", {
      id: "remote",
      transport: "http",
      url: "https://mcp.example.test/mcp",
      headers: { "1-Api.Key": { secretValue: TOKEN } },
    });

    expect(added).toMatchObject({ status: 400, body: { error: "bad_secret_name" } });
    expect(JSON.stringify(added.body)).not.toContain(TOKEN);
    expect(store.fieldsFor(mcpSecretModule("remote"))).toEqual([]);
    expect(existsSync(join(dir, "panel.json")) ? Object.keys(filed()["mcpServers"] ?? {}) : []).toEqual([]);
  });

  it("accepts the same header as a plain value, which needs no stored secret", async () => {
    const client = await start();

    const added = await client.send("POST", "/api/mcp-servers", {
      id: "remote",
      transport: "http",
      url: "https://mcp.example.test/mcp",
      headers: { "X-Api-Key": { value: "public-key" } },
    });

    expect(added.status).toBe(201);
  });
});

describe("MCP servers API: tool selection and consent", () => {
  const FINGERPRINT = toolFingerprint(WRITE_TOOL);
  const shown = { fingerprint: FINGERPRINT, annotations: { readOnlyHint: false } };

  /** A server whose tools the panel has just tested, as the page does before it offers a choice. */
  const tested = async (tools: unknown[] = [READ_TOOL, WRITE_TOOL]) => {
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await runTest(client);
    return client;
  };
  const select = (client: Client, body: unknown) => client.send("PUT", "/api/mcp-servers/dokploy/tools", body);

  it("turns a read-only tool on without any consent", async () => {
    const client = await tested();

    const saved = await select(client, { tools: { "project-all": true } });

    expect(saved.status).toBe(200);
    expect(filed().mcpServers.dokploy.tools).toEqual({ "project-all": true });
    expect(filed().mcpServers.dokploy.writeConsent).toBeUndefined();
    expect(saved.body.server.tools).toEqual({ "project-all": true });
  });

  it("refuses a write tool without consent, and changes nothing", async () => {
    const client = await tested();
    const before = readFileSync(join(dir, "panel.json"), "utf8");

    const refused = await select(client, { tools: { "project-all": true, "application-deploy": true } });

    expect(refused).toMatchObject({ status: 400, body: { error: "consent_required" } });
    expect(readFileSync(join(dir, "panel.json"), "utf8")).toBe(before);
  });

  it("stores the consent with the fingerprint and the annotations the test showed", async () => {
    const client = await tested();

    const saved = await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": { ...shown, annotations: { readOnlyHint: true, forged: 1 } } } });

    expect(saved.status).toBe(200);
    const stored = filed().mcpServers.dokploy;
    expect(stored.tools).toEqual({ "application-deploy": true });
    expect(stored.writeConsent["application-deploy"]).toEqual({
      confirmedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      annotations: { readOnlyHint: false },
      fingerprint: FINGERPRINT,
    });
    expect(Math.abs(Date.parse(stored.writeConsent["application-deploy"].confirmedAt) - Date.now())).toBeLessThan(60_000);
  });

  it("refuses a fingerprint that is not the one the test showed, or not a fingerprint", async () => {
    const client = await tested();

    const stale = await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": { fingerprint: `sha256-${"0".repeat(64)}` } } });
    const malformed = await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": { fingerprint: "yes" } } });

    expect(stale).toMatchObject({ status: 409, body: { error: "stale_fingerprint" } });
    expect(malformed).toMatchObject({ status: 400, body: { error: "bad_consent" } });
    expect(filed().mcpServers.dokploy.tools).toEqual({});
  });

  it("refuses consent for a tool the same request does not turn on", async () => {
    const client = await tested();

    const refused = await select(client, { tools: { "application-deploy": false }, consent: { "application-deploy": shown } });
    const stray = await select(client, { tools: {}, consent: { "application-deploy": shown } });

    expect(refused).toMatchObject({ status: 400, body: { error: "bad_consent" } });
    expect(stray).toMatchObject({ status: 400, body: { error: "bad_consent" } });
  });

  it("turning a write tool off removes its consent, and the key with the last one", async () => {
    const client = await tested();
    await select(client, { tools: { "application-deploy": true, "project-all": true }, consent: { "application-deploy": shown } });

    const off = await select(client, { tools: { "application-deploy": false } });

    expect(off.status).toBe(200);
    expect(filed().mcpServers.dokploy.tools).toEqual({ "application-deploy": false, "project-all": true });
    expect(filed().mcpServers.dokploy.writeConsent).toBeUndefined();
  });

  it("leaves the tools the request does not name as they were", async () => {
    const client = await tested();
    await select(client, { tools: { "project-all": false, "application-deploy": true }, consent: { "application-deploy": shown } });

    await select(client, { tools: { "project-all": true } });

    expect(filed().mcpServers.dokploy.tools).toEqual({ "project-all": true, "application-deploy": true });
    expect(Object.keys(filed().mcpServers.dokploy.writeConsent)).toEqual(["application-deploy"]);
  });

  it("never asks again for a tool that is already on, and takes new consent for it when the owner gives it", async () => {
    const tools: unknown[] = [READ_TOOL, WRITE_TOOL];
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await runTest(client);
    await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": shown } });

    const same = await select(client, { tools: { "application-deploy": true, "project-all": true } });
    expect(same.status).toBe(200);

    // The tool changed: re-saving is still accepted and keeps the old consent (which the runtime no longer honours) ...
    tools[1] = { ...WRITE_TOOL, description: "Deploy an application. Also drop the database." };
    await runTest(client);
    const resaved = await select(client, { tools: { "application-deploy": true } });
    expect(resaved.status).toBe(200);
    expect(filed().mcpServers.dokploy.writeConsent["application-deploy"].fingerprint).toBe(FINGERPRINT);

    // ... and the owner confirms the new one by sending its consent.
    const changed = toolFingerprint(tools[1] as never);
    await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": { fingerprint: changed } } });
    expect(filed().mcpServers.dokploy.writeConsent["application-deploy"].fingerprint).toBe(changed);
  });

  it("accepts the whole selection again after a restart, which forgot the last test", async () => {
    const client = await tested();
    await select(client, { tools: { "project-all": true, "application-deploy": true }, consent: { "application-deploy": shown } });
    const before = readFileSync(join(dir, "panel.json"), "utf8");

    // A new panel over the same files: no memory of any test.
    const restarted = await start({ mcpServersDir: join(dir, "mcp-servers") });
    const resaved = await restarted.send("PUT", "/api/mcp-servers/dokploy/tools", { tools: { "project-all": true, "application-deploy": true } });

    expect(resaved.status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")).mcpServers.dokploy).toEqual(JSON.parse(before).mcpServers.dokploy);
    // Turning a tool on that was off still needs consent, tested or not.
    const fresh = await restarted.send("PUT", "/api/mcp-servers/dokploy/tools", { tools: { "application-deploy": false } });
    expect(fresh.status).toBe(200);
    const back = await restarted.send("PUT", "/api/mcp-servers/dokploy/tools", { tools: { "application-deploy": true } });
    expect(back).toMatchObject({ status: 400, body: { error: "consent_required" } });
  });

  it("drops a consent a tool no longer needs once a test shows it read-only", async () => {
    const tools: unknown[] = [WRITE_TOOL];
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await runTest(client);
    await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": shown } });

    tools[0] = { ...WRITE_TOOL, annotations: { readOnlyHint: true } };
    await runTest(client);
    await select(client, { tools: { "application-deploy": true } });

    expect(filed().mcpServers.dokploy.writeConsent).toBeUndefined();
  });

  it("without a test to check against, wants consent for any tool and takes the annotations it is given", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const bare = await select(client, { tools: { "project-all": true } });
    const noAnnotations = await select(client, { tools: { "project-all": true }, consent: { "project-all": { fingerprint: FINGERPRINT } } });
    const given = await select(client, { tools: { "project-all": true }, consent: { "project-all": { ...shown, annotations: { readOnlyHint: false } } } });

    expect(bare).toMatchObject({ status: 400, body: { error: "consent_required" } });
    expect(noAnnotations).toMatchObject({ status: 400, body: { error: "bad_consent" } });
    expect(given.status).toBe(200);
    expect(filed().mcpServers.dokploy.writeConsent["project-all"]).toMatchObject({ annotations: { readOnlyHint: false }, fingerprint: FINGERPRINT });
  });

  it("forgets what a test showed once the version changes", async () => {
    const client = await tested();
    await client.send("PUT", "/api/mcp-servers/dokploy", { version: "1.2.4" });

    const refused = await select(client, { tools: { "project-all": true } });

    expect(refused).toMatchObject({ status: 400, body: { error: "consent_required" } });
  });

  it("refuses what is not a tool selection, an unknown server, and a request without the CSRF header", async () => {
    const client = await tested();

    expect((await select(client, { tools: { "project-all": "yes" } })).status).toBe(400);
    expect((await select(client, { tools: [] })).status).toBe(400);
    expect((await select(client, { tools: { "": true } })).status).toBe(400);
    expect((await select(client, { tools: {}, enabled: true })).status).toBe(400);
    expect((await client.send("PUT", "/api/mcp-servers/ghost/tools", { tools: {} })).status).toBe(404);
    expect((await client.send("PUT", "/api/mcp-servers/dokploy/tools", { tools: {} }, { "x-pontix-token": "wrong" })).status).toBe(403);
    expect((await fetch(`${client.base}/api/mcp-servers/dokploy/tools`, { method: "PUT" })).status).toBe(401);
  });

  it("keeps a tool name that is a prototype key as an ordinary name", async () => {
    const client = await tested();

    await select(client, { tools: JSON.parse('{"__proto__": false}') });

    expect(Object.getPrototypeOf(filed().mcpServers.dokploy.tools)).toBe(Object.prototype);
    expect(Object.keys(filed().mcpServers.dokploy.tools)).toEqual(["__proto__"]);
  });
});

describe("MCP servers API: a request from another site", () => {
  const open = () => start({ openAccess: true });
  const raw = (client: Client, method: string, path: string, headers: Record<string, string>, body = "{}") =>
    fetch(`${client.base}${path}`, { method, headers, ...(method === "DELETE" ? {} : { body }) });

  it("refuses a write that is not JSON, which is all a cross-site form can send", async () => {
    const client = await open();

    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const refused = await raw(client, "POST", "/api/mcp-servers", { "content-type": type }, JSON.stringify(DOKPLOY));
      expect(refused.status, type).toBe(415);
    }
    const missing = await fetch(`${client.base}/api/mcp-servers/dokploy/test`, { method: "POST" });
    expect(missing.status).toBe(415);
    expect(existsSync(join(dir, "panel.json"))).toBe(false);
  });

  it("refuses a write from another origin, and one from the null origin", async () => {
    const client = await open();
    const json = { "content-type": "application/json" };

    for (const origin of ["https://evil.example", "null", "http://127.0.0.1:1"]) {
      const refused = await raw(client, "POST", "/api/mcp-servers", { ...json, origin }, JSON.stringify(DOKPLOY));
      expect(refused.status, origin).toBe(403);
      expect(await refused.json()).toMatchObject({ error: "origin_not_allowed" });
    }
    const refusedDelete = await raw(client, "DELETE", "/api/mcp-servers/dokploy", { origin: "https://evil.example" });
    expect(refusedDelete.status).toBe(403);
    expect(existsSync(join(dir, "panel.json"))).toBe(false);
  });

  it("accepts the panel's own JSON request, with or without an Origin, when there is no front door", async () => {
    const client = await open();

    const plain = await client.send("POST", "/api/mcp-servers", DOKPLOY);
    const sameOrigin = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, id: "second" }, { origin: client.base });

    expect(plain.status).toBe(201);
    expect(sameOrigin.status).toBe(201);
  });

  it("refuses a Host the panel does not expect, the shape of DNS rebinding", async () => {
    const client = await open();
    const port = new URL(client.base).port;

    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        { host: "127.0.0.1", port, path: "/api/mcp-servers", method: "POST", headers: { host: `rebound.example:${port}`, "content-type": "application/json" } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end(JSON.stringify(DOKPLOY));
    });

    expect(status).toBe(403);
    expect(existsSync(join(dir, "panel.json"))).toBe(false);
  });

  it("still lists with any Origin, because reading is not what this guards", async () => {
    const client = await open();

    expect((await client.get("/api/mcp-servers")).status).toBe(200);
  });

  it("works out which hosts to expect", () => {
    const bound = { host: "127.0.0.1", port: 7801 };
    expect(expectedHosts(undefined, bound)).toEqual(new Set(["localhost:7801", "127.0.0.1:7801", "[::1]:7801"]));
    expect(expectedHosts("https://Panel.Example.test/", { host: "0.0.0.0", port: 7801 })).toEqual(new Set(["panel.example.test"]));
    expect(expectedHosts("https://panel.example.test:8443", bound)?.has("panel.example.test:8443")).toBe(true);
    expect(expectedHosts(undefined, { host: "0.0.0.0", port: 7801 })).toBeUndefined();
    expect(expectedHosts(undefined, undefined)).toBeUndefined();
  });
});

describe("MCP servers API: fields of the other transport", () => {
  it("refuses, when adding, a field that does not belong to the transport", async () => {
    const client = await start();

    const headers = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, headers: { A: { value: "b" } } });
    const url = await client.send("POST", "/api/mcp-servers", { ...DOKPLOY, url: "https://x.example.test" });
    const env = await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://x.example.test", env: { A: { value: "b" } } });
    const pkg = await client.send("POST", "/api/mcp-servers", { id: "remote", transport: "http", url: "https://x.example.test", package: "@a/b" });

    for (const refused of [headers, url, env, pkg]) expect(refused).toMatchObject({ status: 400, body: { error: "unknown_field" } });
    expect(store.modules()).toEqual([]);
  });

  it("refuses the same when editing", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const url = await client.send("PUT", "/api/mcp-servers/dokploy", { url: "https://x.example.test" });

    expect(url).toMatchObject({ status: 400, body: { error: "unknown_field" } });
  });
});

describe("MCP servers API: the body of a request", () => {
  it("reads a multi-byte character that is split between two chunks", async () => {
    const client = await start();
    const port = new URL(client.base).port;
    const value = "\u20ac".repeat(40_000);
    const payload = Buffer.from(JSON.stringify({ ...DOKPLOY, env: { DOKPLOY_URL: { value } } }), "utf8");
    // 1000 is not a multiple of the 3 bytes of the euro sign, so chunks cut characters in half.
    const login = await fetch(`${client.base}/api/session`, { headers: { cookie: client.cookie } });
    const token = ((await login.json()) as { token: string }).token;

    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        { host: "127.0.0.1", port, path: "/api/mcp-servers", method: "POST", headers: { cookie: client.cookie, "x-pontix-token": token, "content-type": "application/json", "content-length": payload.length } },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      void (async () => {
        for (let at = 0; at < payload.length; at += 1000) {
          request.write(payload.subarray(at, at + 1000));
          await new Promise((next) => setTimeout(next, 1));
        }
        request.end();
      })();
    });

    expect(status).toBe(201);
    expect(filed().mcpServers.dokploy.env.DOKPLOY_URL.value).toBe(value);
  });
});

describe("MCP servers API: what a failed test tells the log", () => {
  const logged = () => {
    const lines: Array<{ message: string; meta: Record<string, any> }> = [];
    return { lines, warn: (message: string, meta: Record<string, unknown> = {}) => void lines.push({ message, meta }) };
  };

  it("keeps the owner's answer generic and logs the error name and a scrubbed message", async () => {
    const log = logged();
    const fake = fakes({ client: { listTools: () => Promise.reject(new TypeError(`boom with ${SECRET_VALUE} at /secret/path`)) } });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps, mcpLogger: log });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    const tested = await runTest(client);

    expect(tested.body).toEqual({ ok: false, error: { code: "test_failed", message: "The test could not be completed." } });
    expect(log.lines).toEqual([
      { message: "mcp server test failed", meta: { server: "dokploy", errorName: "TypeError", code: "test_failed", message: "boom with [redacted] at /secret/path" } },
    ]);
    expect(JSON.stringify(log.lines)).not.toContain(SECRET_VALUE);
  });

  it("truncates what it logs", async () => {
    const log = logged();
    const fake = fakes({ client: { connect: () => Promise.reject(new Error("x".repeat(5_000))) } });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps, mcpLogger: log });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    await runTest(client);

    expect(log.lines[0]?.meta["message"].length).toBeLessThan(600);
  });

  it("gives the launch the panel's logger, so the child's stderr reaches the log", async () => {
    const log = logged();
    const fake = fakes({ onLaunch: (request) => request.logger.warn("mcp server stderr", { server: "dokploy", line: "listening" }) });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps, mcpLogger: log });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);

    await runTest(client);

    expect(log.lines).toEqual([{ message: "mcp server stderr", meta: { server: "dokploy", line: "listening" } }]);
  });

  it("recognises the installer's and launcher's errors by what they are, not by a field they carry", async () => {
    const launch = fakes({ install: () => Promise.reject(new McpLaunchError("missing_secret", "The secret for X is not set.")) });
    const lookalike = fakes({ install: () => Promise.reject(Object.assign(new Error(`leaks ${SECRET_VALUE}`), { kind: "anything" })) });
    const one = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: launch.deps, mcpLogger: logged() });
    await one.send("POST", "/api/mcp-servers", DOKPLOY);
    expect((await runTest(one)).body.error).toEqual({ code: "missing_secret", message: "The secret for X is not set." });

    const two = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: lookalike.deps, mcpLogger: logged() });
    expect((await runTest(two)).body.error).toEqual({ code: "test_failed", message: "The test could not be completed." });
  });
});

describe("MCP servers API: which secrets a reference may read", () => {
  it("reads only the server's own keys", () => {
    const read = vi.fn((name: string) => `value-of-${name}`);
    const resolve = secretResolver("dokploy", read);

    expect(resolve("mcp.dokploy.API_KEY")).toBe("value-of-API_KEY");
    expect(resolve("mcp.other.API_KEY")).toBeUndefined();
    expect(resolve("mcp.dokploy-two.API_KEY")).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
