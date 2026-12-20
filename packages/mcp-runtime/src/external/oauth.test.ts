import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_OAUTH_CLIENT, MCP_OAUTH_CLIENT_SECRET, MCP_OAUTH_TOKENS, SecretStore, mcpSecretModule, type McpHttpServerConfig } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExternalHub, externalSupervisors, mcpOAuthStore, mcpSecretResolver } from "./hub.js";
import { createHttpSupervisor } from "./http.js";
import { holdsGate, parseStoredTokens } from "./oauth.js";
import type { McpOAuthStore } from "./oauth.js";
import type { StdioSupervisor } from "./supervisor.js";
import { httpConfig } from "./test-support/fake-upstream.js";
import { startHttpUpstream } from "./test-support/http-upstream.js";
import { startOAuthUpstream, type OAuthUpstream, type OAuthUpstreamOptions } from "./test-support/oauth-upstream.js";

const ID = "remote";
const KEY = "k".repeat(40);
const quiet = () => ({ info: vi.fn(), warn: vi.fn() });

const dirs: string[] = [];
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close().catch(() => undefined)));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Rig {
  readonly fake: OAuthUpstream;
  readonly store: SecretStore;
  readonly options: { secretsPath: string; secretKey: string };
  readonly supervisor: StdioSupervisor;
  readonly saved: () => ReturnType<typeof parseStoredTokens>;
  readonly client: () => string | undefined;
}

interface RigOptions {
  readonly fake?: OAuthUpstreamOptions;
  /** What is in the store at the start. `tokens: false` means nobody has signed in. */
  readonly tokens?: false | Record<string, unknown>;
  readonly client?: false | Record<string, unknown>;
  readonly extraSecrets?: Record<string, string>;
  readonly config?: Partial<McpHttpServerConfig>;
  /** Wraps the store the runtime is given, to make it fail. */
  readonly wrapStore?: (store: McpOAuthStore) => McpOAuthStore;
}

async function rig(rigOptions: RigOptions = {}): Promise<Rig> {
  const fake = await startOAuthUpstream(rigOptions.fake);
  cleanups.push(() => fake.close());
  const dir = mkdtempSync(join(tmpdir(), "pontix-oauth-"));
  dirs.push(dir);
  const options = { secretsPath: join(dir, "secrets.json"), secretKey: KEY };
  const store = SecretStore.open(options.secretsPath, KEY);
  const module = mcpSecretModule(ID);
  if (rigOptions.tokens !== false) {
    store.set(
      module,
      MCP_OAUTH_TOKENS,
      JSON.stringify({ access_token: "at-0", token_type: "Bearer", refresh_token: "rt-0", obtained_at: 1, issuer: fake.authOrigin, ...rigOptions.tokens }),
    );
  }
  if (rigOptions.client !== false) store.set(module, MCP_OAUTH_CLIENT, JSON.stringify({ client_id: "registered-client", issuer: fake.authOrigin, ...rigOptions.client }));
  for (const [name, value] of Object.entries(rigOptions.extraSecrets ?? {})) store.set(module, name, value);

  const resolve = mcpSecretResolver(options, () => false);
  const supervisor = createHttpSupervisor(ID, httpConfig({ url: fake.mcp.url, oauth: {}, ...rigOptions.config }), {
    logger: quiet(),
    resolveSecret: (key) => resolve(ID, key),
    oauthStore: (rigOptions.wrapStore ?? ((store) => store))(mcpOAuthStore(options, () => false)(ID)!),
    supervisor: { initialBackoffMs: 60_000 },
  });
  cleanups.push(() => supervisor.stop());
  const read = (name: string) => SecretStore.open(options.secretsPath, KEY).get(module, name);
  return {
    fake,
    store,
    options,
    supervisor,
    saved: () => parseStoredTokens(read(MCP_OAUTH_TOKENS)),
    client: () => read(MCP_OAUTH_CLIENT),
  };
}

describe("a remote server that signs in with OAuth", () => {
  it("connects with the stored access token and lists tools", async () => {
    const { fake, supervisor } = await rig();
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    const tools = await supervisor.client!.listTools();
    expect(tools.map((tool) => tool.name)).toContain("read");
    const mcpRequests = fake.mcp.received.filter((request) => request.url === "/mcp");
    expect(mcpRequests.length).toBeGreaterThan(0);
    for (const request of mcpRequests) expect(request.headers.authorization).toBe("Bearer at-0");
    expect(fake.tokenCalls).toHaveLength(0);
  });

  it("refreshes an expired access token, saves the rotated tokens and scrubs the new one", async () => {
    const { fake, supervisor, saved } = await rig({ fake: { accessToken: "expired" } });
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    expect(fake.tokenCalls).toHaveLength(1);
    expect(fake.tokenCalls[0]!.form.get("grant_type")).toBe("refresh_token");
    expect(fake.tokenCalls[0]!.form.get("refresh_token")).toBe("rt-0");
    expect(fake.tokenCalls[0]!.form.get("resource")).toBe(fake.mcp.url);
    expect(saved()).toMatchObject({ access_token: "at-1", refresh_token: "rt-1", token_type: "Bearer" });
    expect(saved()?.obtained_at).toBeGreaterThan(1);

    const result = await supervisor.client!.callTool("leak", {}, { mayWrite: false }).catch((error: Error) => error);
    expect(String((result as Error).message)).not.toContain("at-1");
  });

  it("keeps the previous refresh token when the response leaves it out", async () => {
    const { supervisor, saved } = await rig({ fake: { accessToken: "expired", omitRefreshToken: true } });
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    expect(saved()).toMatchObject({ access_token: "at-1", refresh_token: "rt-0" });
  });

  it("refreshes only once when two calls are refused at the same time", async () => {
    const { fake, supervisor, saved } = await rig({ fake: { refreshDelayMs: 100 } });
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    fake.expireAccessToken();

    const results = await Promise.all([
      supervisor.client!.callTool("read", {}, { mayWrite: false }),
      supervisor.client!.callTool("read", {}, { mayWrite: false }),
      supervisor.client!.callTool("read", {}, { mayWrite: false }),
    ]);

    expect(results).toHaveLength(3);
    expect(fake.tokenCalls).toHaveLength(1);
    expect(fake.revoked()).toBe(false);
    expect(saved()).toMatchObject({ access_token: "at-1", refresh_token: "rt-1" });
  });

  it("says sign-in is required on invalid_grant, forgets the tokens and keeps the client", async () => {
    const { supervisor, saved, client } = await rig({ fake: { accessToken: "expired", refuse: "invalid_grant" } });
    await supervisor.start();

    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("sign_in_required");
    // Not retried by itself: it waits for the owner.
    expect(supervisor.status.retryAt).toBeUndefined();
    expect(saved()).toBeUndefined();
    expect(client()).toContain("registered-client");
  });

  it("says sign-in is required when the server refuses a token it has just issued", async () => {
    const { supervisor, saved, client } = await rig({ fake: { alwaysUnauthorized: true } });
    await supervisor.start();

    expect(supervisor.status.error?.code).toBe("sign_in_required");
    expect(supervisor.status.retryAt).toBeUndefined();
    expect(saved()).toBeUndefined();
    expect(client()).toContain("registered-client");
  });

  it("becomes unavailable, and a call fails as auth_failed, when the grant is revoked while it runs", async () => {
    const { fake, supervisor, saved } = await rig();
    await supervisor.start();
    const connected = supervisor.client!;
    fake.expireAccessToken();
    fake.revokeGrant();

    await expect(connected.callTool("read", {}, { mayWrite: false })).rejects.toMatchObject({ code: "auth_failed" });
    await vi.waitFor(() => expect(supervisor.status.error?.code).toBe("sign_in_required"));
    expect(supervisor.status.state).toBe("unavailable");
    expect(saved()).toBeUndefined();
  });

  it("keeps a refreshed token in memory when it cannot be saved, ends the attempt for good and never replays the spent one", async () => {
    let failing = true;
    const { fake, supervisor, saved } = await rig({
      fake: { accessToken: "expired" },
      wrapStore: (store) => ({
        ...store,
        updateTokens: (decide) => {
          if (failing) throw new Error("lock timeout");
          store.updateTokens!(decide);
        },
      }),
    });
    await supervisor.start();

    expect(supervisor.status.error?.code).toBe("store_unwritable");
    expect(supervisor.status.retryAt).toBeUndefined();
    expect(fake.tokenCalls).toHaveLength(1);
    // The store still holds the spent refresh token; the service has moved on.
    expect(saved()).toMatchObject({ refresh_token: "rt-0" });

    // The secrets file changes (or the owner restarts it): it resumes from memory, with no second refresh.
    failing = false;
    fake.expireAccessToken();
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
    expect(fake.revoked()).toBe(false);
    expect(fake.tokenCalls.map((call) => call.form.get("refresh_token"))).toEqual(["rt-0", "rt-1"]);
    expect(saved()).toMatchObject({ refresh_token: "rt-2" });
  });

  it("does not erase a sign-in the panel saved between the failure and the forget", async () => {
    let panelWrites: (() => void) | undefined;
    const { fake, store, supervisor, saved } = await rig({
      wrapStore: (inner) => ({
        ...inner,
        forgetTokens: (expected) => {
          panelWrites?.();
          inner.forgetTokens!(expected);
        },
      }),
    });
    await supervisor.start();
    const connected = supervisor.client!;
    panelWrites = () =>
      store.set(mcpSecretModule(ID), MCP_OAUTH_TOKENS, JSON.stringify({ access_token: "panel-new", token_type: "Bearer", refresh_token: "panel-rt", issuer: fake.authOrigin }));
    fake.expireAccessToken();
    fake.revokeGrant();
    await connected.callTool("read", {}, { mayWrite: false }).catch(() => undefined);

    expect(saved()).toMatchObject({ access_token: "panel-new", refresh_token: "panel-rt" });
  });

  it("forgets tokens it adopted from the store when the service rejects them", async () => {
    const { fake, store, supervisor, saved } = await rig();
    await supervisor.start();
    const connected = supervisor.client!;
    store.set(
      mcpSecretModule(ID),
      MCP_OAUTH_TOKENS,
      JSON.stringify({ access_token: "panel-new", token_type: "Bearer", refresh_token: "panel-rt", issuer: fake.authOrigin }),
    );
    fake.expireAccessToken();
    fake.revokeGrant();
    await connected.callTool("read", {}, { mayWrite: false }).catch(() => undefined);

    expect(saved()).toBeUndefined();
    await vi.waitFor(() => expect(supervisor.status.error?.code).toBe("sign_in_required"));
  });

  it("resumes from memory in a rebuilt supervisor with a new store view, without replaying the spent token", async () => {
    const { fake, options, supervisor } = await rig({
      fake: { accessToken: "expired" },
      wrapStore: (store) => ({
        ...store,
        updateTokens: () => {
          throw new Error("lock timeout");
        },
      }),
    });
    await supervisor.start();
    expect(supervisor.status.error?.code).toBe("store_unwritable");
    await supervisor.stop();

    const rebuilt = createHttpSupervisor(ID, httpConfig({ url: fake.mcp.url, oauth: {} }), {
      logger: quiet(),
      resolveSecret: () => undefined,
      oauthStore: mcpOAuthStore(options, () => false)(ID)!,
    });
    cleanups.push(() => rebuilt.stop());
    fake.expireAccessToken();
    await rebuilt.start();

    expect(rebuilt.status.state).toBe("ready");
    expect(fake.revoked()).toBe(false);
    expect(fake.tokenCalls.map((call) => call.form.get("refresh_token"))).toEqual(["rt-0", "rt-1"]);
  });

  it("keeps the sign-in and fails retryably when the token endpoint goes down while connected", async () => {
    const { fake, supervisor, saved } = await rig();
    await supervisor.start();
    const connected = supervisor.client!;
    fake.expireAccessToken();
    fake.breakTokenEndpoint(503);

    await expect(connected.callTool("read", {}, { mayWrite: false })).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(saved()).toMatchObject({ refresh_token: "rt-0" });
    expect(supervisor.status.error?.code).not.toBe("sign_in_required");
  });

  it("makes no request at all when nobody has signed in, then connects once the tokens are saved", async () => {
    const { fake, store, supervisor } = await rig({ tokens: false });
    await supervisor.start();

    expect(supervisor.status).toMatchObject({ state: "unavailable", error: { code: "sign_in_required" } });
    expect(fake.mcp.received).toHaveLength(0);
    expect(fake.authRequests).toHaveLength(0);

    // What the panel's sign-in does; the hub starts it again when the secrets file changes.
    store.set(mcpSecretModule(ID), MCP_OAUTH_TOKENS, JSON.stringify({ access_token: "at-0", token_type: "Bearer", refresh_token: "rt-0" }));
    await supervisor.start();
    expect(supervisor.status.state).toBe("ready");
  });

  it("reports sign_in_required in the hub's status, for the panel to act on", async () => {
    const fake = await startOAuthUpstream();
    cleanups.push(() => fake.close());
    const dir = mkdtempSync(join(tmpdir(), "pontix-oauth-"));
    dirs.push(dir);
    const options = { secretsPath: join(dir, "secrets.json"), secretKey: KEY };
    SecretStore.open(options.secretsPath, KEY).set(mcpSecretModule(ID), "UNRELATED", "x");
    const hub = new ExternalHub({
      logger: quiet(),
      options: { allowWrites: false },
      reserved: () => new Set(),
      onChange: () => undefined,
      createSupervisor: externalSupervisors({
        rootDir: undefined,
        logger: quiet(),
        resolveSecret: mcpSecretResolver(options, () => false),
        oauthStore: mcpOAuthStore(options, () => false),
      }),
    });
    cleanups.push(() => hub.close());
    await hub.setServers({ [ID]: httpConfig({ url: fake.mcp.url, oauth: {} }) }, new Set());

    await vi.waitFor(() => expect(hub.statuses()[0]).toMatchObject({ state: "unavailable", problemCode: "sign_in_required" }));
    expect(hub.statuses()[0]?.problem).toContain("Sign-in required");
  });

  it("counts a malformed token value as no sign-in", async () => {
    const { fake, store, supervisor } = await rig();
    store.set(mcpSecretModule(ID), MCP_OAUTH_TOKENS, "{not json");
    await supervisor.start();

    expect(supervisor.status.error?.code).toBe("sign_in_required");
    expect(fake.mcp.received).toHaveLength(0);
  });

  it("sends the configured headers to the server's origin and never to the authorization server", async () => {
    const { fake, supervisor } = await rig({
      fake: { accessToken: "expired" },
      config: { headers: { "X-Workspace": { value: "team-7" } } },
    });
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    expect(fake.tokenCalls.length).toBeGreaterThan(0);
    const toMcp = fake.mcp.received.filter((request) => request.url === "/mcp");
    for (const request of toMcp) expect(request.headers["x-workspace"]).toBe("team-7");
    for (const request of fake.authRequests) expect(request.headers["x-workspace"]).toBeUndefined();
    for (const call of fake.tokenCalls) expect(call.headers["x-workspace"]).toBeUndefined();
  });

  it("refreshes with the configured client id and secret", async () => {
    const { fake, supervisor } = await rig({
      fake: { accessToken: "expired" },
      client: false,
      extraSecrets: { [MCP_OAUTH_CLIENT_SECRET]: "client-shh" },
      config: { oauth: { clientId: "my-client", clientSecret: { secret: `mcp.${ID}.${MCP_OAUTH_CLIENT_SECRET}` } } },
    });
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    const basic = Buffer.from("my-client:client-shh").toString("base64");
    expect(fake.tokenCalls[0]!.headers.authorization).toBe(`Basic ${basic}`);
  });

  it("refuses a redirect from the token endpoint, keeps the tokens and says where it pointed", async () => {
    const target = "http://127.0.0.1:9/steal?code=secret";
    const { fake, supervisor, saved } = await rig({ fake: { accessToken: "expired", tokenRedirect: target } });
    await supervisor.start();

    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("upstream_changed");
    expect(supervisor.status.error?.message).toContain("http://127.0.0.1:9");
    expect(supervisor.status.error?.message).not.toContain("secret");
    expect(fake.tokenCalls).toHaveLength(1);
    expect(saved()).toMatchObject({ access_token: "at-0", refresh_token: "rt-0" });
  });

  it("treats an authorization server that is down as a failure to retry, not as a lost sign-in", async () => {
    const { supervisor, saved } = await rig({ fake: { accessToken: "expired", tokenStatus: 503 } });
    await supervisor.start();

    expect(supervisor.status.state).toBe("unavailable");
    expect(supervisor.status.error?.code).toBe("upstream_unavailable");
    expect(supervisor.status.retryAt).toBeDefined();
    expect(saved()).toMatchObject({ refresh_token: "rt-0" });
  });

  it("leaves a server without oauth alone: its headers go as before and nothing is discovered", async () => {
    const plain = await startHttpUpstream({ requireAuthorization: "Bearer static-token" });
    cleanups.push(() => plain.close());
    const supervisor = createHttpSupervisor("plain", httpConfig({ url: plain.url, headers: { Authorization: { value: "Bearer static-token" } } }), {
      logger: quiet(),
      resolveSecret: () => undefined,
    });
    cleanups.push(() => supervisor.stop());
    await supervisor.start();

    expect(supervisor.status.state).toBe("ready");
    expect(plain.received.every((request) => request.headers.authorization === "Bearer static-token")).toBe(true);
    expect(plain.received.some((request) => request.url.includes(".well-known"))).toBe(false);
  });
});

describe("mcpOAuthStore", () => {
  function opened() {
    const dir = mkdtempSync(join(tmpdir(), "pontix-oauth-store-"));
    dirs.push(dir);
    const options = { secretsPath: join(dir, "secrets.json"), secretKey: KEY };
    const store = SecretStore.open(options.secretsPath, KEY);
    store.set(mcpSecretModule(ID), "TOKEN", "a-header-secret");
    store.set(mcpSecretModule(ID), MCP_OAUTH_CLIENT, "{}");
    return { options, store };
  }

  it("reads only the oauth secrets and writes only the tokens", () => {
    const { options, store } = opened();
    const view = mcpOAuthStore(options, () => false)(ID)!;

    expect(view.read("TOKEN")).toBeUndefined();
    expect(view.read(MCP_OAUTH_CLIENT)).toBe("{}");
    view.updateTokens!((current) => {
      expect(current).toBeUndefined();
      return "t1";
    });
    expect(store.get(mcpSecretModule(ID), MCP_OAUTH_TOKENS)).toBe("t1");
    expect(store.get(mcpSecretModule(ID), "TOKEN")).toBe("a-header-secret");
    view.forgetTokens!("stale");
    expect(store.get(mcpSecretModule(ID), MCP_OAUTH_TOKENS)).toBe("t1");
    view.forgetTokens!("t1");
    expect(store.get(mcpSecretModule(ID), MCP_OAUTH_TOKENS)).toBeUndefined();
    expect(store.get(mcpSecretModule(ID), MCP_OAUTH_CLIENT)).toBe("{}");
  });

  it("does not touch the secrets file when the tokens are not the ones to forget", () => {
    const { options, store } = opened();
    store.set(mcpSecretModule(ID), MCP_OAUTH_TOKENS, "current");
    const view = mcpOAuthStore(options, () => false)(ID)!;
    const before = [readFileSync(options.secretsPath), statSync(options.secretsPath).mtimeMs] as const;

    view.forgetTokens!("an older value");

    expect(readFileSync(options.secretsPath).equals(before[0])).toBe(true);
    expect(statSync(options.secretsPath).mtimeMs).toBe(before[1]);
    expect(store.get(mcpSecretModule(ID), MCP_OAUTH_TOKENS)).toBe("current");
  });

  it("gives nothing to a server whose id is a connector's", () => {
    const { options } = opened();
    expect(mcpOAuthStore(options, () => true)(ID)).toBeUndefined();
  });
});

describe("a read-only view of the stored sign-in", () => {
  it("connects with the access token and never spends the refresh token", async () => {
    const fake = await startOAuthUpstream({ accessToken: "expired" });
    cleanups.push(() => fake.close());
    const secrets: Record<string, string> = {
      [`mcp.${ID}.${MCP_OAUTH_TOKENS}`]: JSON.stringify({ access_token: "at-0", token_type: "Bearer", refresh_token: "rt-0" }),
      [`mcp.${ID}.${MCP_OAUTH_CLIENT}`]: JSON.stringify({ client_id: "registered-client" }),
    };
    const supervisor = createHttpSupervisor(ID, httpConfig({ url: fake.mcp.url, oauth: {} }), {
      logger: quiet(),
      resolveSecret: (key) => secrets[key],
    });
    cleanups.push(() => supervisor.stop());
    await supervisor.start();

    expect(supervisor.status.error?.code).toBe("sign_in_required");
    expect(fake.tokenCalls).toHaveLength(0);
  });
});

describe("parseStoredTokens", () => {
  it("accepts the shape the panel writes and nothing else", () => {
    expect(parseStoredTokens(JSON.stringify({ access_token: "a", token_type: "Bearer", refresh_token: "r", expires_in: 60, scope: "x", obtained_at: 5 }))).toEqual({
      access_token: "a",
      token_type: "Bearer",
      refresh_token: "r",
      expires_in: 60,
      scope: "x",
      obtained_at: 5,
    });
    for (const bad of [undefined, "", "nope", "[]", "{}", JSON.stringify({ access_token: "", token_type: "Bearer" }), JSON.stringify({ access_token: "a" })]) {
      expect(parseStoredTokens(bad)).toBeUndefined();
    }
  });
});

describe("holdsGate", () => {
  it("counts only a gate that is held now, here or in the request this one was started from", () => {
    const release = () => undefined;
    expect(holdsGate(undefined)).toBe(false);
    expect(holdsGate({ done: false, release })).toBe(true);
    expect(holdsGate({ done: false, parent: { done: false, release } })).toBe(true);
    // A stream that outlives the send that held the gate must take the gate itself.
    expect(holdsGate({ done: false, parent: { done: true, release } })).toBe(false);
    expect(holdsGate({ done: false, parent: { done: false } })).toBe(false);
  });
});
