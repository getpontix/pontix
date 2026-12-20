import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PendingAuthorizations, SecretStore, mcpSecretModule } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServersApi } from "./mcp-servers-api.js";
import { createPanel } from "./server.js";
import { startUpstream, type Upstream } from "./test-support/http-upstream.js";
import { ISSUED, startOAuthUpstream, type OAuthUpstream, type OAuthUpstreamOptions } from "./test-support/oauth-upstream.js";

const PASSPHRASE = "a-long-enough-passphrase";
const KEY = "0123456789abcdef0123456789abcdef";

let dir: string;
let store: SecretStore;
const stops: Array<() => Promise<void>> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-mcp-oauth-"));
  store = SecretStore.open(join(dir, "secrets.json"), KEY);
  const cli = join(dir, "fake-pontix");
  writeFileSync(cli, `#!/bin/sh\necho '{"modules":[{"id":"mercadona","displayName":"Mercadona","sourceKind":"private_api","category":"supermarket","credentials":[],"tools":[]}]}'\n`);
  chmodSync(cli, 0o755);
  writeFileSync(join(dir, "catalog.json"), JSON.stringify({ connectors: [] }));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const stop of stops.splice(0)) await stop();
  rmSync(dir, { recursive: true, force: true });
});

interface Client {
  readonly base: string;
  readonly send: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  /** The provider's redirect: cross-site, so no cookie. */
  readonly callback: (query: Record<string, string>) => Promise<{ status: number; text: string }>;
}

async function start(statusFile = join(dir, "status.json"), withStore = true): Promise<Client> {
  const { server, listen } = createPanel({
    passphrase: PASSPHRASE,
    configPath: join(dir, "panel.json"),
    catalogPath: join(dir, "catalog.json"),
    sources: { cli: join(dir, "fake-pontix"), envFile: join(dir, "pontix.env"), statusFile, iconDir: join(dir, "icons") },
    ...(withStore ? { secrets: store } : {}),
    mcpLogger: { warn: () => undefined },
    updates: null,
    iconFetcher: null,
    port: 0,
  });
  const base = `http://127.0.0.1:${(await listen()).port}`;
  stops.push(() => new Promise<void>((done) => server.close(() => done())));
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: PASSPHRASE }),
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const token = ((await login.json()) as { token: string }).token;
  return {
    base,
    send: async (method, path, body, headers) => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { cookie, "x-pontix-token": token, ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    },
    callback: async (query) => {
      const response = await fetch(`${base}/oauth/callback?${new URLSearchParams(query)}`, { redirect: "manual" });
      return { status: response.status, text: await response.text() };
    },
  };
}

const upstreams: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(upstreams.splice(0).map((started) => started.close()));
});
async function oauthUpstream(options?: OAuthUpstreamOptions): Promise<OAuthUpstream> {
  const started = await startOAuthUpstream(options);
  upstreams.push(started);
  return started;
}

const secretsOf = (id: string) => ({
  tokens: store.get(mcpSecretModule(id), "oauth_tokens"),
  client: store.get(mcpSecretModule(id), "oauth_client"),
});

/** Adds the server and starts its sign-in; the answer is what the browser would open. */
async function begin(client: Client, upstream: OAuthUpstream, oauth: unknown = {}, id = "notes") {
  const added = await client.send("POST", "/api/mcp-servers", { id, transport: "http", url: upstream.mcpUrl, oauth });
  expect(added.status).toBe(201);
  const started = await client.send("POST", `/api/mcp-servers/${id}/oauth/start`);
  return { started, url: started.status === 200 ? new URL(started.body.authorizationUrl) : undefined };
}

describe("MCP OAuth sign-in: start and callback", () => {
  it("registers a client, signs in and stores the client and the tokens the runtime reads", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream, { scope: "read" });

    expect(started.status).toBe(200);
    expect(Object.keys(started.body)).toEqual(["authorizationUrl"]);
    expect(`${url?.origin}${url?.pathname}`).toBe(`${upstream.origin}/authorize`);
    const params = url?.searchParams as URLSearchParams;
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("client-1");
    expect(params.get("redirect_uri")).toBe(`${client.base}/oauth/callback`);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("resource")).toBe(upstream.mcpUrl);
    expect(params.get("scope")).toBe("read");
    expect(params.get("state")?.length).toBeGreaterThanOrEqual(32);
    expect(upstream.registrations).toEqual([
      {
        redirect_uris: [`${client.base}/oauth/callback`],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        client_name: "Pontix",
        scope: "read",
      },
    ]);
    // Nothing is stored before the owner comes back.
    expect(secretsOf("notes")).toEqual({ tokens: undefined, client: undefined });

    const code = upstream.authorize(started.body.authorizationUrl);
    const page = await client.callback({ code, state: params.get("state") as string, iss: upstream.origin });

    expect(page.status).toBe(200);
    expect(page.text).toContain("signed in");
    expect(JSON.parse(secretsOf("notes").tokens as string)).toMatchObject({
      access_token: ISSUED.accessToken,
      token_type: "Bearer",
      refresh_token: ISSUED.refreshToken,
      expires_in: 3600,
      scope: "read",
      issuer: upstream.origin,
      obtained_at: expect.any(Number),
    });
    expect(JSON.parse(secretsOf("notes").client as string)).toMatchObject({ client_id: "client-1", issuer: upstream.origin });
    // The exchange carried the PKCE verifier and the resource; no configured header went to the authorization server.
    expect(upstream.tokenCalls[0]?.get("resource")).toBe(upstream.mcpUrl);
    const listed = await client.send("GET", "/api/mcp-servers");
    expect(listed.body.servers[0].oauth.signedIn).toBe(true);
    for (const text of [page.text, JSON.stringify(listed.body), JSON.stringify(started.body)]) {
      expect(text).not.toContain(ISSUED.accessToken);
      expect(text).not.toContain(ISSUED.refreshToken);
      expect(text).not.toContain(code);
    }
  });

  it("reuses the stored client for the same issuer instead of registering again", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const first = await begin(client, upstream);
    await client.callback({ code: upstream.authorize(first.started.body.authorizationUrl), state: first.url?.searchParams.get("state") as string });

    const again = await client.send("POST", "/api/mcp-servers/notes/oauth/start");

    expect(again.status).toBe(200);
    expect(upstream.registrations).toHaveLength(1);
    expect(new URL(again.body.authorizationUrl).searchParams.get("client_id")).toBe("client-1");
  });

  it("uses the configured client id and secret and never registers", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream, { clientId: "pre-registered", clientSecret: { secretValue: "shh-client" } });

    expect(started.status).toBe(200);
    expect(url?.searchParams.get("client_id")).toBe("pre-registered");
    expect(upstream.registrations).toHaveLength(0);

    const page = await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state: url?.searchParams.get("state") as string });

    expect(page.status).toBe(200);
    expect(JSON.parse(secretsOf("notes").tokens as string).access_token).toBe(ISSUED.accessToken);
    // The configured client is the config's, not a stored registration.
    expect(secretsOf("notes").client).toBeUndefined();
    expect(upstream.tokenCalls[0]?.get("client_secret")).toBe("shh-client");
    expect(page.text).not.toContain("shh-client");
  });

  it("asks for a client id when the server has no registration endpoint, or refuses to register", async () => {
    const client = await start();
    for (const [id, options] of [["none", { noRegistration: true }], ["refused", { registrationFails: true }]] as const) {
      const upstream = await oauthUpstream(options);
      const { started } = await begin(client, upstream, {}, id);

      expect(started.status).toBe(409);
      expect(started.body.error).toBe("oauth_client_needed");
    }
  });

  it("answers a typed error when the server cannot be discovered, and does not follow a redirect", async () => {
    const target = await startUpstream();
    const redirecting: Upstream = await startUpstream({ redirectTo: target.url });
    upstreams.push(target, redirecting);
    const client = await start();
    const added = await client.send("POST", "/api/mcp-servers", { id: "moved", transport: "http", url: redirecting.url, oauth: {} });
    expect(added.status).toBe(201);

    const started = await client.send("POST", "/api/mcp-servers/moved/oauth/start");

    expect(started.status).toBe(502);
    expect(started.body.error).toBe("oauth_discovery_failed");
    expect(target.received).toHaveLength(0);
  });

  it("refuses a state that is unknown, already used or expired", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream);
    const state = url?.searchParams.get("state") as string;

    expect((await client.callback({ code: "c", state: "never-minted" })).status).toBe(400);

    const code = upstream.authorize(started.body.authorizationUrl);
    expect((await client.callback({ code, state })).status).toBe(200);
    const reused = await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state });
    expect(reused.status).toBe(400);
    expect(reused.text).toContain("cannot be used");

    const second = await client.send("POST", "/api/mcp-servers/notes/oauth/start");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    const late = await client.callback({
      code: upstream.authorize(second.body.authorizationUrl),
      state: new URL(second.body.authorizationUrl).searchParams.get("state") as string,
    });
    expect(late.status).toBe(400);
    expect(upstream.tokenCalls).toHaveLength(1);
  });

  it("refuses an answer from another issuer (RFC 9207) without trading the code", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream);

    const page = await client.callback({
      code: upstream.authorize(started.body.authorizationUrl),
      state: url?.searchParams.get("state") as string,
      iss: "https://evil.example.test",
    });

    expect(page.status).toBe(400);
    expect(upstream.tokenCalls).toHaveLength(0);
    expect(secretsOf("notes").tokens).toBeUndefined();
  });

  it("refuses an answer with no issuer when the server says its answers carry one", async () => {
    const upstream = await oauthUpstream({ issRequired: true });
    const client = await start();
    const { started, url } = await begin(client, upstream);
    const state = url?.searchParams.get("state") as string;

    const page = await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state });

    expect(page.status).toBe(400);
    expect(upstream.tokenCalls).toHaveLength(0);
    expect(secretsOf("notes").tokens).toBeUndefined();
  });

  it("does not leave tokens behind for a server removed or edited while the code is being traded", async () => {
    const upstream = await oauthUpstream({ tokenDelayMs: 300 });
    const client = await start();
    for (const change of ["remove", "edit"] as const) {
      const id = change;
      const { started, url } = await begin(client, upstream, {}, id);
      const pending = client.callback({ code: upstream.authorize(started.body.authorizationUrl), state: url?.searchParams.get("state") as string });
      const calls = upstream.tokenCalls.length + 1;
      while (upstream.tokenCalls.length < calls) await new Promise((resolve) => setTimeout(resolve, 5));

      if (change === "remove") await client.send("DELETE", `/api/mcp-servers/${id}`);
      else await client.send("PUT", `/api/mcp-servers/${id}`, { oauth: { clientId: "another-client" } });
      const page = await pending;

      expect(page.status).toBe(409);
      expect(secretsOf(id)).toEqual({ tokens: undefined, client: undefined });
    }
  });

  it("answers 500 when the credential store cannot be written, saving nothing", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream);
    vi.spyOn(store, "update").mockImplementation(() => {
      throw new Error("disk full");
    });

    const page = await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state: url?.searchParams.get("state") as string });
    vi.restoreAllMocks();

    expect(page.status).toBe(500);
    expect(page.text).not.toContain("disk full");
    expect(page.text).not.toContain(ISSUED.accessToken);
    expect(secretsOf("notes").tokens).toBeUndefined();
  });

  it("answers 501 with no credential store, and 503 before the panel knows its address", async () => {
    const upstream = await oauthUpstream();
    const noStore = await start(join(dir, "status.json"), false);
    await noStore.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url: upstream.mcpUrl, oauth: {} });
    expect(await noStore.send("POST", "/api/mcp-servers/notes/oauth/start")).toMatchObject({ status: 501, body: { error: "no_credential_store" } });

    // The route as the server calls it before it is listening: no redirect address yet.
    const api = new McpServersApi({ configPath: join(dir, "panel.json"), secrets: store, statusFile: join(dir, "status.json"), connectorIds: async () => new Set() });
    const answered: { status?: number; body?: string } = {};
    const response = {
      headersSent: false,
      writeHead(status: number) {
        answered.status = status;
        return this;
      },
      end(body: string) {
        answered.body = body;
      },
    };
    await api.handle(
      { action: "oauthStart", id: "notes" },
      {
        request: { method: "POST", headers: { host: "x", "content-type": "application/json" } } as never,
        response: response as never,
        csrfPassed: true,
        readBody: async () => ({}),
        signIn: { pending: new PendingAuthorizations(), redirectUri: undefined },
      },
    );
    expect(answered.status).toBe(503);
    expect(JSON.parse(answered.body as string).error).toBe("address_unknown");
  });

  it("says a denied authorization was not completed, saves nothing and spends the state", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream);
    const state = url?.searchParams.get("state") as string;

    const denied = await client.callback({ error: "access_denied", state });

    expect(denied.status).toBe(400);
    expect(denied.text).toContain("access_denied");
    expect(secretsOf("notes")).toEqual({ tokens: undefined, client: undefined });
    expect((await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state })).status).toBe(400);
  });

  it("reports a code the server refuses without echoing anything it sent", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { url } = await begin(client, upstream);

    const page = await client.callback({ code: "forged-code-0123", state: url?.searchParams.get("state") as string });

    expect(page.status).toBe(502);
    expect(page.text).not.toContain("forged-code-0123");
    expect(page.text).not.toContain("invalid_grant");
    expect(secretsOf("notes").tokens).toBeUndefined();
  });

  it("does not save a sign-in for a server that was edited while the owner was signing in", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    const { started, url } = await begin(client, upstream);
    const other = await oauthUpstream();
    await client.send("PUT", "/api/mcp-servers/notes", { url: other.mcpUrl });

    const page = await client.callback({ code: upstream.authorize(started.body.authorizationUrl), state: url?.searchParams.get("state") as string });

    expect(page.status).toBe(409);
    expect(upstream.tokenCalls).toHaveLength(0);
    expect(secretsOf("notes").tokens).toBeUndefined();
  });

  it("asks for the resource the metadata declares as it states it, when the server's url falls under it", async () => {
    // Notion declares its origin and serves the endpoint at /mcp.
    const parent = await oauthUpstream({ resourcePath: "" });
    const equal = await oauthUpstream({ resourcePath: "/mcp" });
    const client = await start();

    const fromParent = await begin(client, parent, {}, "parent");
    const fromEqual = await begin(client, equal, {}, "equal");

    expect(fromParent.started.status).toBe(200);
    expect(new URL(fromParent.url?.searchParams.get("resource") as string).href).toBe(new URL(parent.origin).href);
    const page = await client.callback({ code: parent.authorize(fromParent.started.body.authorizationUrl), state: fromParent.url?.searchParams.get("state") as string });
    expect(page.status).toBe(200);
    expect(new URL(parent.tokenCalls[0]?.get("resource") as string).href).toBe(new URL(parent.origin).href);
    expect(fromEqual.started.status).toBe(200);
    expect(fromEqual.url?.searchParams.get("resource")).toBe(equal.mcpUrl);
  });

  it("refuses a declared resource that does not contain the server's url", async () => {
    const client = await start();
    for (const [id, resourcePath] of [["sibling", "/other"], ["deeper", "/mcp/deeper"]] as const) {
      const upstream = await oauthUpstream({ resourcePath });
      const { started } = await begin(client, upstream, {}, id);

      expect(started.status).toBe(502);
      expect(started.body.error).toBe("oauth_discovery_failed");
      expect(upstream.registrations).toHaveLength(0);
    }
  });

  it("refuses a server without oauth, an unknown id and a connector's id, and a request without a session or the CSRF header", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "plain", transport: "http", url: upstream.mcpUrl, headers: {} });

    expect(await client.send("POST", "/api/mcp-servers/plain/oauth/start")).toMatchObject({ status: 400, body: { error: "not_oauth" } });
    expect(await client.send("POST", "/api/mcp-servers/ghost/oauth/start")).toMatchObject({ status: 404, body: { error: "unknown_server" } });
    expect(await client.send("POST", "/api/mcp-servers/mercadona/oauth/start")).toMatchObject({ status: 404, body: { error: "unknown_server" } });
    expect((await client.send("POST", "/api/mcp-servers/plain/oauth/start", undefined, { "x-pontix-token": "wrong" })).status).toBe(403);
    expect((await client.send("POST", "/api/mcp-servers/plain/oauth/start", undefined, { cookie: "" })).status).toBe(401);
    expect((await client.send("POST", "/api/mcp-servers/plain/oauth/start", undefined, { origin: "https://evil.example.test" })).status).toBe(403);
  });
});

describe("MCP OAuth: add and edit", () => {
  const url = "https://mcp.example.test/mcp";
  const filed = () => JSON.parse(readFileSync(join(dir, "panel.json"), "utf8")) as Record<string, any>;
  const signedIn = (id = "notes") => {
    store.set(mcpSecretModule(id), "oauth_tokens", JSON.stringify({ access_token: "a", token_type: "Bearer" }));
    store.set(mcpSecretModule(id), "oauth_client", JSON.stringify({ client_id: "c", issuer: "https://auth.example.test" }));
  };

  it("adds an http server with oauth, keeping the client secret in the store and a reference in the file", async () => {
    const client = await start();

    const added = await client.send("POST", "/api/mcp-servers", {
      id: "notes",
      transport: "http",
      url,
      oauth: { scope: "read write", clientId: "client-1", clientSecret: { secretValue: "shh-client" } },
    });

    expect(added.status).toBe(201);
    expect(filed()["mcpServers"]["notes"].oauth).toEqual({ scope: "read write", clientId: "client-1", clientSecret: { secret: "mcp.notes.oauth_client_secret" } });
    expect(store.get(mcpSecretModule("notes"), "oauth_client_secret")).toBe("shh-client");
    expect(added.body.server.oauth).toEqual({
      scope: "read write",
      clientId: "client-1",
      clientSecret: { kind: "secret", set: true },
      signedIn: false,
    });
    expect(JSON.stringify(added.body)).not.toContain("shh-client");
  });

  it("refuses oauth on a stdio server, an unknown oauth field, an empty secret and an Authorization header beside it", async () => {
    const client = await start();
    const stdio = { id: "dok", transport: "stdio", package: "@dokploy/mcp", version: "1.2.3" };

    expect((await client.send("POST", "/api/mcp-servers", { ...stdio, oauth: {} })).body.error).toBe("unknown_field");
    expect((await client.send("POST", "/api/mcp-servers", { id: "a", transport: "http", url, oauth: { token: "x" } })).body.error).toBe("bad_oauth");
    expect((await client.send("POST", "/api/mcp-servers", { id: "b", transport: "http", url, oauth: { clientSecret: { secretValue: "" } } })).body.error).toBe("bad_oauth");
    const header = await client.send("POST", "/api/mcp-servers", { id: "c", transport: "http", url, oauth: {}, headers: { Authorization: { value: "Bearer x" } } });
    expect(header.body.error).toBe("invalid_server");
    expect(store.fieldsFor(mcpSecretModule("b"))).toEqual([]);
  });

  it("changes the scope and secret on edit, and keeps the tokens when neither the url nor the client changed", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url, oauth: { clientId: "client-1" } });
    signedIn();

    const edited = await client.send("PUT", "/api/mcp-servers/notes", { oauth: { scope: "read", clientSecret: { secretValue: "new-secret" } } });

    expect(edited.status).toBe(200);
    expect(filed()["mcpServers"]["notes"].oauth).toEqual({ scope: "read", clientId: "client-1", clientSecret: { secret: "mcp.notes.oauth_client_secret" } });
    expect(store.get(mcpSecretModule("notes"), "oauth_client_secret")).toBe("new-secret");
    expect(secretsOf("notes").tokens).toBeDefined();
    expect(secretsOf("notes").client).toBeDefined();
    expect(edited.body.server.oauth.signedIn).toBe(true);
  });

  it("forgets the tokens and the registered client when the url changes", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url, oauth: {} });
    signedIn();

    const edited = await client.send("PUT", "/api/mcp-servers/notes", { url: "https://other.example.test/mcp" });

    expect(edited.status).toBe(200);
    expect(secretsOf("notes")).toEqual({ tokens: undefined, client: undefined });
    expect(edited.body.server.oauth.signedIn).toBe(false);
  });

  it("forgets the tokens and the registered client when the client id changes or is removed", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url, oauth: { clientId: "client-1" } });
    signedIn();
    await client.send("PUT", "/api/mcp-servers/notes", { oauth: { clientId: "client-2" } });
    expect(secretsOf("notes")).toEqual({ tokens: undefined, client: undefined });

    signedIn();
    await client.send("PUT", "/api/mcp-servers/notes", { oauth: { clientId: null } });
    expect(secretsOf("notes")).toEqual({ tokens: undefined, client: undefined });
    expect(filed()["mcpServers"]["notes"].oauth).toEqual({});
  });

  it("removes oauth with null and forgets every oauth secret", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url, oauth: { clientId: "client-1", clientSecret: { secretValue: "shh" } } });
    signedIn();

    const edited = await client.send("PUT", "/api/mcp-servers/notes", { oauth: null });

    expect(edited.status).toBe(200);
    expect(filed()["mcpServers"]["notes"]).not.toHaveProperty("oauth");
    expect(store.fieldsFor(mcpSecretModule("notes"))).toEqual([]);
    expect(edited.body.server).not.toHaveProperty("oauth");
  });

  it("refuses oauth on an edit of a stdio server", async () => {
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "dok", transport: "stdio", package: "@dokploy/mcp", version: "1.2.3" });

    expect((await client.send("PUT", "/api/mcp-servers/dok", { oauth: {} })).body.error).toBe("unknown_field");
  });
});

describe("MCP OAuth: what the runtime reports and what a test does", () => {
  it("passes the runtime's problem code to the view", async () => {
    const statusFile = join(dir, "status.json");
    const client = await start(statusFile);
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url: "https://mcp.example.test/mcp", oauth: {} });
    writeFileSync(
      statusFile,
      JSON.stringify({
        pid: process.pid,
        events: [],
        mcpServers: [{ id: "notes", state: "failed", tools: [], needsConsent: [], problem: "Sign-in required", problemCode: "sign_in_required" }],
      }),
    );

    const listed = await client.send("GET", "/api/mcp-servers");

    expect(listed.body.servers[0].status).toMatchObject({ state: "failed", problem: "Sign-in required", problemCode: "sign_in_required" });
  });

  it("tests an oauth server with an expired token without refreshing it, and says a sign-in is needed", async () => {
    const upstream = await oauthUpstream();
    const client = await start();
    await client.send("POST", "/api/mcp-servers", { id: "notes", transport: "http", url: upstream.mcpUrl, oauth: {} });
    store.set(
      mcpSecretModule("notes"),
      "oauth_tokens",
      JSON.stringify({ access_token: "stale", token_type: "Bearer", refresh_token: "rt-old", expires_in: 3600, issuer: upstream.origin, obtained_at: Date.now() - 2 * 3600 * 1000 }),
    );
    store.set(mcpSecretModule("notes"), "oauth_client", JSON.stringify({ client_id: "client-1", issuer: upstream.origin }));

    await client.send("POST", "/api/mcp-servers/notes/test");
    let result: { status: number; body: any } = { status: 0, body: {} };
    for (let attempt = 0; attempt < 300 && result.body.state !== "done"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      result = await client.send("GET", "/api/mcp-servers/notes/test");
    }

    expect(result.body.state).toBe("done");
    expect(result.body.ok).toBe(false);
    expect(result.body.error.code).toBe("sign_in_required");
    // The one refresher is `pontix serve`: a test never spends the rotating refresh token.
    expect(upstream.tokenCalls).toHaveLength(0);
    expect(upstream.calls.some((call) => call.url === "/token")).toBe(false);
    expect(JSON.parse(secretsOf("notes").tokens as string).refresh_token).toBe("rt-old");
    expect(JSON.stringify(result.body)).not.toContain("rt-old");
  });
});
