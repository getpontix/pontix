import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PontixError, SecretStore, mcpSecretModule, toolFingerprint } from "@pontix/core";
import { McpInstallError, mcpServersDir } from "@pontix/mcp-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpServersRoot, type McpTestDeps, type McpTestLimits, type TestClient } from "./mcp-server-test.js";
import { parseMcpServersRoute } from "./mcp-servers-api.js";
import { createPanel } from "./server.js";

const PASSPHRASE = "a-long-enough-passphrase";
const KEY = "0123456789abcdef0123456789abcdef";
const SECRET_VALUE = "dk-live-0123456789";

let dir: string;
let store: SecretStore;
let stop: () => Promise<void>;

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
  await stop?.();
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
}

async function start(options: StartOptions = {}): Promise<Client> {
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli: options.cli ?? join(dir, "fake-pontix"), envFile: join(dir, "pontix.env"), statusFile: options.statusFile ?? join(dir, "status.json"), iconDir: join(dir, "icons") },
    ...(options.secrets === false ? {} : { secrets: store }),
    ...(options.mcpServersDir === undefined ? {} : { mcpServersDir: options.mcpServersDir }),
    ...(options.mcpTestDeps === undefined ? {} : { mcpTestDeps: options.mcpTestDeps }),
    ...(options.mcpTestLimits === undefined ? {} : { mcpTestLimits: options.mcpTestLimits }),
    updates: null,
    iconFetcher: null,
    port: 0,
  });
  const address = await listen();
  const base = `http://127.0.0.1:${address.port}`;
  stop = () => new Promise<void>((done) => server.close(() => done()));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const token = ((await login.json()) as { token: string }).token;
  const send: Client["send"] = async (method, path, body, headers) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, "x-pontix-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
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

const filed = () => JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")) as Record<string, any>;

describe("MCP servers API: routes", () => {
  it("parses the routes it owns and nothing else", () => {
    expect(parseMcpServersRoute("GET", "/api/mcp-servers")).toEqual({ action: "list" });
    expect(parseMcpServersRoute("POST", "/api/mcp-servers")).toEqual({ action: "add" });
    expect(parseMcpServersRoute("PUT", "/api/mcp-servers/dokploy")).toEqual({ action: "edit", id: "dokploy" });
    expect(parseMcpServersRoute("DELETE", "/api/mcp-servers/Bad%20Id")).toEqual({ action: "remove", id: "Bad Id" });
    expect(parseMcpServersRoute("PUT", "/api/mcp-servers/dokploy/enabled")).toEqual({ action: "enabled", id: "dokploy" });
    expect(parseMcpServersRoute("POST", "/api/mcp-servers/dokploy/test")).toEqual({ action: "test", id: "dokploy" });
    expect(parseMcpServersRoute("GET", "/api/mcp-servers/dokploy/test")).toBeUndefined();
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
function fakes(behaviour: { install?: () => Promise<never>; client?: Partial<TestClient>; tools?: unknown[]; hold?: boolean } = {}): Fakes {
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
      launches.push({ request: request as unknown as Record<string, any>, secret: await request.resolveSecret("mcp.dokploy.DOKPLOY_API_KEY") });
      return { makeTransport: () => { throw new Error("fake: no transport"); }, secrets: [SECRET_VALUE] };
    },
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

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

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

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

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

    const matching = await client.send("POST", "/api/mcp-servers/dokploy/test");
    expect(matching.body.tools.find((tool: any) => tool.name === "application-deploy")).toMatchObject({ enabled: true, consented: true });

    const stale = JSON.parse(readFileSync(join(dir, "panel.json"), "utf8"));
    stale.mcpServers.dokploy.writeConsent["application-deploy"].fingerprint = `sha256-${"0".repeat(64)}`;
    writeFileSync(join(dir, "panel.json"), JSON.stringify(stale));
    const changed = await client.send("POST", "/api/mcp-servers/dokploy/test");
    expect(changed.body.tools.find((tool: any) => tool.name === "application-deploy")).toMatchObject({ enabled: true, consented: false });
  });

  it("does not try a remote server, which is not supported yet", async () => {
    const fake = fakes();
    const client = await withServer({ mcpTestDeps: fake.deps }, { id: "remote", transport: "http", url: "https://mcp.example.test/mcp" });

    const tested = await client.send("POST", "/api/mcp-servers/remote/test");

    expect(tested).toMatchObject({ status: 200, body: { ok: false, error: { code: "not_supported" } } });
    expect(fake.installs).toEqual([]);
  });

  it("answers with the install's own code and message, and still closes", async () => {
    const fake = fakes({ install: () => Promise.reject(new McpInstallError("integrity_mismatch", "does not match the pinned integrity")) });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(tested).toMatchObject({ status: 200, body: { ok: false, error: { code: "integrity_mismatch", message: "does not match the pinned integrity" } } });
    expect(JSON.stringify(tested.body)).not.toContain("    at ");
  });

  it("maps a PontixError from the upstream to its code", async () => {
    const fake = fakes({ client: { connect: () => Promise.reject(new PontixError("auth_failed", "The server refused the credentials.")) } });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(tested.body).toEqual({ ok: false, error: { code: "auth_failed", message: "The server refused the credentials." } });
    expect(fake.closed()).toBe(1);
  });

  it("reports an unexpected error by its name only, never its text or stack", async () => {
    const fake = fakes({ client: { listTools: () => Promise.reject(new Error(`boom with ${SECRET_VALUE} at /secret/path`)) } });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(tested.body).toEqual({ ok: false, error: { code: "test_failed", message: "The test could not be completed." } });
  });

  it("gives up on a server that never answers, and closes it", async () => {
    const fake = fakes({ client: { connect: () => new Promise(() => undefined) } });
    const client = await withServer({ mcpTestDeps: fake.deps, mcpTestLimits: { sessionTimeoutMs: 30 } });

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(tested.body).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(fake.closed()).toBe(1);
  });

  it("does not wait for a close that never finishes", async () => {
    const fake = fakes({ client: { close: () => new Promise(() => undefined), connect: () => Promise.reject(new PontixError("upstream_unavailable", "down")) } });
    const client = await withServer({ mcpTestDeps: fake.deps, mcpTestLimits: { closeTimeoutMs: 20 } });

    const tested = await client.send("POST", "/api/mcp-servers/dokploy/test");

    expect(tested.body.error.code).toBe("upstream_unavailable");
  });

  it("refuses a second test of the same server while one runs", async () => {
    const fake = fakes({ hold: true });
    const client = await withServer({ mcpTestDeps: fake.deps });

    const first = client.send("POST", "/api/mcp-servers/dokploy/test");
    await vi.waitFor(() => expect(fake.installs).toHaveLength(1));
    const second = await client.send("POST", "/api/mcp-servers/dokploy/test");
    fake.release();

    expect(second).toMatchObject({ status: 409, body: { error: "test_in_progress" } });
    expect((await first).body.ok).toBe(true);
    // Free again afterwards.
    expect((await client.send("POST", "/api/mcp-servers/dokploy/test")).body.ok).toBe(true);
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

describe("MCP servers API: tool selection and consent", () => {
  const FINGERPRINT = toolFingerprint(WRITE_TOOL);
  const shown = { fingerprint: FINGERPRINT, annotations: { readOnlyHint: false } };

  /** A server whose tools the panel has just tested, as the page does before it offers a choice. */
  const tested = async (tools: unknown[] = [READ_TOOL, WRITE_TOOL]) => {
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await client.send("POST", "/api/mcp-servers/dokploy/test");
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

  it("does not ask again for a tool that is already on, until a test shows it changed", async () => {
    const tools: unknown[] = [READ_TOOL, WRITE_TOOL];
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await client.send("POST", "/api/mcp-servers/dokploy/test");
    await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": shown } });

    const same = await select(client, { tools: { "application-deploy": true, "project-all": true } });
    expect(same.status).toBe(200);

    tools[1] = { ...WRITE_TOOL, description: "Deploy an application. Also drop the database." };
    await client.send("POST", "/api/mcp-servers/dokploy/test");
    const changed = await select(client, { tools: { "application-deploy": true } });

    expect(changed).toMatchObject({ status: 400, body: { error: "consent_required" } });
  });

  it("drops a consent a tool no longer needs once a test shows it read-only", async () => {
    const tools: unknown[] = [WRITE_TOOL];
    const fake = fakes({ tools });
    const client = await start({ mcpServersDir: join(dir, "mcp-servers"), mcpTestDeps: fake.deps });
    await client.send("POST", "/api/mcp-servers", DOKPLOY);
    await client.send("POST", "/api/mcp-servers/dokploy/test");
    await select(client, { tools: { "application-deploy": true }, consent: { "application-deploy": shown } });

    tools[0] = { ...WRITE_TOOL, annotations: { readOnlyHint: true } };
    await client.send("POST", "/api/mcp-servers/dokploy/test");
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
