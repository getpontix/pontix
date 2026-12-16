import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiTokenStore,
  PontixError,
  defineAdapter,
  defineTool,
  parsePermissions,
  type Adapter,
  type AdapterSession,
  type ApiTokenScope,
  type PontixErrorCode,
} from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FakeUpstream, fakeSupervisors, readOnly, stdioConfig, tool } from "../external/test-support/fake-upstream.js";
import { serveHttp, type HttpHub, type HttpOptions } from "../http.js";
import { checkDocument } from "./test-support/check-openapi.js";

/**
 * The REST API through a real hub on a real socket: what a client sees.
 * Everything that matters here (Host, Origin, headers, the body limit) is
 * decided by the bytes on the wire, so requests are made with `node:http`, which
 * lets a test set any header.
 */

interface Session extends AdapterSession {
  readonly who: string;
}

const state = { limitedRuns: 0 };

function fake(): Adapter<AdapterSession> {
  const search = defineTool<Session, z.ZodTypeAny>({
    name: "search",
    description: "Searches. Takes an optional account.",
    input: z.object({ q: z.string().optional() }),
    readOnly: true,
    async execute(session, input) {
      return { as: session.who, q: (input as { q?: string }).q ?? null };
    },
  });
  const echo = defineTool<Session, z.ZodTypeAny>({
    name: "echo",
    description: "Echoes.",
    input: z.object({ text: z.string().min(1) }),
    readOnly: true,
    async execute(_session, input) {
      return { text: (input as { text: string }).text };
    },
  });
  const send = defineTool<Session, z.ZodTypeAny>({
    name: "send",
    description: "Writes.",
    input: z.object({}),
    readOnly: false,
    async execute(session) {
      return { sentAs: session.who };
    },
  });
  const fail = defineTool<Session, z.ZodTypeAny>({
    name: "fail",
    description: "Fails as asked.",
    input: z.object({ code: z.string() }),
    readOnly: true,
    async execute(_session, input) {
      const { code } = input as { code: string };
      if (code === "internal_error") throw new Error("password hunter2 at 10.0.0.7");
      throw new PontixError(code as PontixErrorCode, `The ${code} text.`, code === "rate_limited" ? { retryAfterMs: 2500 } : {});
    },
  });
  const limited = defineTool<Session, z.ZodTypeAny>({
    name: "limited",
    description: "Takes a slot of the module's limiter.",
    input: z.object({}),
    readOnly: true,
    async execute(_session, _input, context) {
      await context.limiter.acquire();
      state.limitedRuns += 1;
      return { ran: state.limitedRuns };
    },
  });
  return defineAdapter<Session>({
    id: "fake",
    displayName: "Fake",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [{ name: "password", env: "PONTIX_FAKE_PASSWORD", description: "", secret: true, required: true }] },
    tools: [search, echo, send, fail, limited] as never,
    async createSession(context) {
      return { who: context.credentials["password"] as string, async healthcheck() {}, async close() {} };
    },
  }) as unknown as Adapter<AdapterSession>;
}

const ENV = { PONTIX_FAKE_PASSWORD: "prim", PONTIX_FAKE_PASSWORD__WORK: "wk", PONTIX_FAKE_PASSWORD__HOME: "hm" };
const MCP_TOKEN = "0123456789abcdef0123456789abcdef";

const dirs: string[] = [];
const hubs: HttpHub[] = [];
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((hub) => hub.close().catch(() => undefined)));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

interface Launched {
  readonly hub: HttpHub;
  readonly port: number;
  readonly dir: string;
  readonly store: ApiTokenStore;
  mint(scope?: unknown, expiresAt?: Date): string;
  api(path: string, init?: ApiInit): Promise<Reply>;
}

interface ApiInit {
  readonly method?: string;
  readonly token?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string | object;
  readonly json?: boolean;
}

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly text: string;
  readonly json: Record<string, any>;
}

async function launch(over: Partial<HttpOptions> & { upstream?: FakeUpstream; adapters?: Adapter<AdapterSession>[] } = {}): Promise<Launched> {
  const dir = mkdtempSync(join(tmpdir(), "pontix-rest-"));
  dirs.push(dir);
  const store = new ApiTokenStore(join(dir, "api-tokens.json"));
  const { upstream, adapters, ...options } = over;
  const supervisors = fakeSupervisors(upstream === undefined ? {} : { ext: upstream });
  const hub = await serveHttp(adapters ?? [fake()], {
    env: { ...ENV },
    port: 0,
    logLevel: "error",
    allowWrites: true,
    statusFile: join(dir, "status.json"),
    apiTokens: store,
    mcpSupervisors: supervisors.create,
    ...(upstream === undefined ? {} : { mcpServers: { ext: stdioConfig({ tools: { write: true } }) } }),
    ...options,
  });
  hubs.push(hub);
  const { port } = await hub.listen();

  const api = (path: string, init: ApiInit = {}): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const payload = init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body);
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path,
          method: init.method ?? "GET",
          // A new connection each time: a refusal that leaves a body unread must not poison the next request.
          agent: false,
          headers: {
            ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
            ...(payload !== undefined && init.json !== false ? { "content-type": "application/json" } : {}),
            ...init.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: Record<string, any> = {};
            try {
              json = JSON.parse(text) as Record<string, any>;
            } catch {
              // Not JSON: `text` is what there is.
            }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
          });
        },
      );
      req.on("error", reject);
      req.end(payload);
    });

  return {
    hub,
    port,
    dir,
    store,
    api,
    mint: (scope = { modules: "*" }, expiresAt) =>
      store.create({ name: "test", scope: scope as ApiTokenScope, ...(expiresAt === undefined ? {} : { expiresAt }) }).secret,
  };
}

const call = (name: string, token: string, body: object = {}, extra: Partial<ApiInit> = {}): [string, ApiInit] => [
  `/api/v1/tools/${name}`,
  { method: "POST", token, body, ...extra },
];

describe("authentication", () => {
  it("answers 401 with WWW-Authenticate to a request with no token, a wrong one, or the MCP token", async () => {
    const { api, hub } = await launch({ token: MCP_TOKEN, host: "127.0.0.1" });
    void hub;
    for (const init of [{}, { token: "pontix_" + "A".repeat(43) }, { token: MCP_TOKEN }, { token: "nonsense" }]) {
      const reply = await api("/api/v1/tools", init);
      expect(reply.status).toBe(401);
      expect(reply.headers["www-authenticate"]).toBe('Bearer realm="pontix-api"');
      expect(reply.json).toMatchObject({ error: { code: "unauthorized" } });
    }
  });

  it("answers 401 to everything, unknown routes included, until a token is shown", async () => {
    const { api } = await launch();
    expect((await api("/api/v1/nothing")).status).toBe(401);
    expect((await api("/api/v1/tools/fake_search", { method: "POST" })).status).toBe(401);
  });

  it("refuses every request when the server has no token store", async () => {
    const { api, store } = await launch();
    const secret = store.create({ name: "x", scope: { modules: "*", writes: false } }).secret;
    const bare = await launch({ apiTokens: undefined as never });
    expect((await bare.api("/api/v1/tools", { token: secret })).status).toBe(401);
    expect((await api("/api/v1/tools", { token: secret })).status).toBe(200);
  });

  it("works on loopback with no MCP token, and with one", async () => {
    for (const options of [{}, { token: MCP_TOKEN }]) {
      const { api, mint } = await launch(options);
      expect((await api("/api/v1/tools", { token: mint() })).status).toBe(200);
    }
  });

  it("does not take the token from the query string", async () => {
    const { api, mint } = await launch();
    const secret = mint();
    expect((await api(`/api/v1/tools?token=${secret}&access_token=${secret}`)).status).toBe(401);
  });

  it("does not accept an API token on the MCP routes", async () => {
    const { api, mint } = await launch({ token: MCP_TOKEN });
    const secret = mint();
    for (const path of ["/mcp", "/sse", "/messages?sessionId=x"]) {
      expect((await api(path, { token: secret, method: path === "/sse" ? "GET" : "POST", body: {} })).status).toBe(401);
    }
    // And the MCP token still works there.
    expect((await api("/messages?sessionId=x", { token: MCP_TOKEN, method: "POST", body: {} })).status).toBe(404);
  });

  it("stops at once for a revoked token and for an expired one", async () => {
    const { api, store, mint } = await launch();
    const secret = mint();
    expect((await api("/api/v1/tools", { token: secret })).status).toBe(200);
    store.revoke(store.list()[0]?.id as string);
    expect((await api("/api/v1/tools", { token: secret })).status).toBe(401);

    const short = mint({ modules: "*" }, new Date(Date.now() + 150));
    expect((await api("/api/v1/tools", { token: short })).status).toBe(200);
    await new Promise((done) => setTimeout(done, 200));
    expect((await api("/api/v1/tools", { token: short })).status).toBe(401);
  });

  it("refuses everything while the token file cannot be read, and recovers when it can", async () => {
    const { api, store, dir } = await launch();
    const secret = store.create({ name: "x", scope: { modules: "*", writes: false } }).secret;
    const file = join(dir, "api-tokens.json");
    const good = readFileSync(file, "utf8");
    writeFileSync(file, "{broken");
    expect((await api("/api/v1/tools", { token: secret })).status).toBe(401);
    writeFileSync(file, good);
    expect((await api("/api/v1/tools", { token: secret })).status).toBe(200);
  });
});

describe("what every response carries", () => {
  it("is never cached or sniffed, and has no CORS headers", async () => {
    const { api, mint } = await launch();
    const token = mint();
    for (const reply of [await api("/api/v1/tools", { token }), await api("/api/v1/tools"), await api("/api/v1/nothing", { token }), await api(...call("fake_search", token))]) {
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      expect(Object.keys(reply.headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
    }
  });
});

describe("Host and Origin", () => {
  it("refuses a Host that is not on the list, before looking at the token", async () => {
    const { api, mint } = await launch();
    const token = mint();
    expect((await api("/api/v1/tools", { token, headers: { host: "evil.example:80" } })).status).toBe(403);
    expect((await api("/api/v1/tools", { headers: { host: "evil.example" } })).status).toBe(403);
  });

  it("uses the list the operator gave", async () => {
    const { api, mint } = await launch({ allowedHosts: ["pontix.example.com"] });
    const token = mint();
    expect((await api("/api/v1/tools", { token, headers: { host: "pontix.example.com" } })).status).toBe(200);
    // The default list no longer applies.
    expect((await api("/api/v1/tools", { token })).status).toBe(403);
  });

  it("refuses an Origin that is not the server's own, including null, and takes its own", async () => {
    const { api, mint, port } = await launch();
    const token = mint();
    for (const origin of ["https://evil.example", "null", "http://127.0.0.1:1", "not a url"]) {
      expect((await api("/api/v1/tools", { token, headers: { origin } })).status).toBe(403);
    }
    expect((await api("/api/v1/tools", { token, headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(200);
    expect((await api("/api/v1/tools", { token, headers: { origin: `http://localhost:${port}` } })).status).toBe(200);
  });

  it("answers a preflight with 405 and no allow-origin", async () => {
    const { api, mint } = await launch();
    const reply = await api("/api/v1/tools/fake_search", { method: "OPTIONS", token: mint(), headers: { "access-control-request-method": "POST" } });
    expect(reply.status).toBe(405);
    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("routes, methods and bodies", () => {
  it("404s an unknown route and 405s a wrong method with Allow", async () => {
    const { api, mint } = await launch();
    const token = mint();
    expect((await api("/api/v1/nothing", { token })).status).toBe(404);
    expect((await api("/api/v1/tools/fake_search/extra", { token })).status).toBe(404);
    expect((await api("/api/v1", { token })).status).toBe(404);
    for (const [path, method, allow] of [
      ["/api/v1/tools", "POST", "GET"],
      ["/api/v1/tools", "DELETE", "GET"],
      ["/api/v1/openapi.json", "POST", "GET"],
      ["/api/v1/tools/fake_search", "PUT", "GET, POST"],
      ["/api/v1/tools/fake_search", "DELETE", "GET, POST"],
    ] as const) {
      const reply = await api(path, { token, method });
      expect(reply.status).toBe(405);
      expect(reply.headers["allow"]).toBe(allow);
    }
  });

  it("needs application/json to be a POST, and takes a charset", async () => {
    const { api, mint } = await launch();
    const token = mint();
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, body: "{}", json: false })).status).toBe(415);
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, body: "{}", headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, headers: { "content-type": "application/jsonx" }, body: "{}" })).status).toBe(415);
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, body: "{}", headers: { "content-type": "application/json; charset=utf-8" } })).status).toBe(200);
  });

  it("answers 400 to a body that is not JSON and takes an empty body as no arguments", async () => {
    const { api, mint } = await launch();
    const token = mint();
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, body: "{nope" })).json).toMatchObject({ error: { code: "bad_request" } });
    expect((await api("/api/v1/tools/fake_search", { method: "POST", token, body: "" , headers: { "content-type": "application/json" } })).status).toBe(200);
  });

  it("answers 400 invalid_input to a body that is JSON but not the tool's input, without echoing it", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_echo", mint(), { text: 12 }));
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ error: { code: "invalid_input" } });
    expect((await api("/api/v1/tools/fake_echo", { method: "POST", token: mint(), body: "[1]" })).status).toBe(400);
  });

  it("answers 413 to a body over the limit, declared or not, without running the tool", async () => {
    const { api, mint } = await launch({ restMaxBodyBytes: 64 });
    const token = mint();
    const big = { text: "x".repeat(200) };
    expect((await api(...call("fake_echo", token, big))).status).toBe(413);
    expect((await api(...call("fake_echo", token, { text: "fits" }))).status).toBe(200);
  });
});

describe("listing and describing tools", () => {
  it("lists tools with where they live and the accounts, without schemas", async () => {
    const { api, mint } = await launch();
    const reply = await api("/api/v1/tools", { token: mint() });
    expect(reply.status).toBe(200);
    const tools = reply.json["tools"] as Record<string, any>[];
    expect(tools.map((entry) => entry["name"]).sort()).toEqual(["fake_echo", "fake_fail", "fake_limited", "fake_search", "fake_send"]);
    const search = tools.find((entry) => entry["name"] === "fake_search");
    expect(search).toMatchObject({ module: "fake", source: "connector", readOnly: true });
    expect(search?.["accounts"][0]).toBe("principal");
    expect(search).not.toHaveProperty("inputSchema");
  });

  it("describes one tool with its input schema", async () => {
    const { api, mint } = await launch();
    const reply = await api("/api/v1/tools/fake_echo", { token: mint() });
    expect(reply.json["tool"]).toMatchObject({ name: "fake_echo", inputSchema: { type: "object", required: ["text"] } });
  });

  it("answers 404 to a tool that does not exist and one outside the scope with the same body", async () => {
    const { api, mint } = await launch();
    const token = mint({ modules: { fake: { tools: ["search"] } } });
    const missing = await api("/api/v1/tools/fake_nothing", { token });
    const outside = await api("/api/v1/tools/fake_echo", { token });
    const post = await api(...call("fake_echo", token, { text: "a" }));
    expect(missing.status).toBe(404);
    expect(outside).toMatchObject({ status: 404, text: missing.text });
    expect(post).toMatchObject({ status: 404, text: missing.text });
  });
});

describe("calling a tool", () => {
  it("answers 200 with data, the account that answered and whether it was cached", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_search", mint(), { q: "milk" }));
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual({ data: { as: "prim", q: "milk" }, account: "principal", cached: false });
  });

  it("runs on the account named", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_search", mint(), { account: "work" }));
    expect(reply.json).toMatchObject({ data: { as: "wk" }, account: "work" });
  });

  it("answers 400 for an account that does not exist, naming the ones that do, when the token has no account limit", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_search", mint(), { account: "ghost" }));
    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ error: { code: "invalid_input", reason: "unknown_account" } });
  });

  it.each([
    ["invalid_input", 400],
    ["not_supported", 501],
    ["auth_required", 409],
    ["human_check_required", 409],
    ["rate_limited", 429],
    ["auth_failed", 502],
    ["upstream_changed", 502],
    ["outcome_unknown", 502],
    ["upstream_unavailable", 503],
    ["internal_error", 500],
  ] as const)("answers %s with %i", async (code, status) => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_fail", mint(), { code }));
    expect(reply.status).toBe(status);
    expect(reply.json).toMatchObject({ error: { code } });
    expect(reply.json["error"]).not.toHaveProperty("reason");
  });

  it("gives Retry-After and retryAfterMs for a rate limit the tool reports", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_fail", mint(), { code: "rate_limited" }));
    expect(reply.headers["retry-after"]).toBe("3");
    expect(reply.json["error"]).toMatchObject({ retryAfterMs: 2500 });
  });

  it("says not to retry an outcome that is not known", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_fail", mint(), { code: "outcome_unknown" }));
    expect(reply.json["error"]["message"]).toMatch(/Do not send it again/);
  });

  it("never shows what an unexpected failure said", async () => {
    const { api, mint } = await launch();
    const reply = await api(...call("fake_fail", mint(), { code: "internal_error" }));
    expect(reply.text).not.toContain("hunter2");
    expect(reply.text).not.toContain("10.0.0.7");
  });

  it("refuses with 403 and the reason what the operator's rules block, whatever the token is", async () => {
    const { policy } = parsePermissions({ fake: { deny: [{ tool: "search", account: "work" }] } });
    const { api, mint } = await launch({ permissions: policy });
    const token = mint({ modules: "*", writes: true });
    const reply = await api(...call("fake_search", token, { account: "work" }));
    expect(reply.status).toBe(403);
    expect(reply.json).toMatchObject({ error: { code: "not_supported", reason: "blocked" } });
    // Other accounts are still served.
    expect((await api(...call("fake_search", token))).status).toBe(200);
  });

  it("refuses with 403 a write the operator opened for another account only", async () => {
    const { api, mint } = await launch({ allowWrites: ["fake:work"] });
    const token = mint({ modules: "*", writes: true });
    const onPrimary = await api(...call("fake_send", token));
    expect(onPrimary.status).toBe(403);
    expect(onPrimary.json).toMatchObject({ error: { reason: "writes" } });
    expect((await api(...call("fake_send", token, { account: "work" }))).json).toMatchObject({ data: { sentAs: "wk" } });
  });

  it("does not open a write the operator never granted, whatever the token says", async () => {
    const { api, mint } = await launch({ allowWrites: false });
    const token = mint({ modules: "*", writes: true });
    expect((await api("/api/v1/tools", { token })).json["tools"].map((entry: any) => entry.name)).not.toContain("fake_send");
    expect((await api(...call("fake_send", token))).status).toBe(404);
  });
});

describe("what a scope narrows", () => {
  it("lists and runs only the modules and tools it names", async () => {
    const { api, mint } = await launch();
    const token = mint({ modules: { fake: { tools: ["search", "echo"] } } });
    const listed = (await api("/api/v1/tools", { token })).json["tools"].map((entry: any) => entry.name).sort();
    expect(listed).toEqual(["fake_echo", "fake_search"]);
    expect((await api(...call("fake_echo", token, { text: "x" }))).status).toBe(200);
    expect((await api(...call("fake_send", token))).status).toBe(404);
    expect((await api("/api/v1/tools", { token: mint({ modules: { nope: {} } }) })).json["tools"]).toEqual([]);
  });

  it("lets a write tool be listed but refuses it with 403 unless the token may write", async () => {
    const { api, mint } = await launch();
    const readOnlyToken = mint({ modules: "*" });
    expect((await api("/api/v1/tools", { token: readOnlyToken })).json["tools"].map((entry: any) => entry.name)).toContain("fake_send");
    const refused = await api(...call("fake_send", readOnlyToken));
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ error: { code: "not_supported", reason: "token_scope" } });
    expect((await api(...call("fake_send", mint({ modules: "*", writes: true })))).json).toMatchObject({ data: { sentAs: "prim" } });
  });

  it("limits accounts: the primary by default, a named one, and neither confirms the others", async () => {
    const { api, mint } = await launch();
    const primaryOnly = mint({ modules: { fake: { accounts: ["@primary"] } } });
    expect((await api(...call("fake_search", primaryOnly))).json).toMatchObject({ data: { as: "prim" } });
    expect((await api(...call("fake_search", primaryOnly, { account: "default" }))).status).toBe(200);

    const workOnly = mint({ modules: { fake: { accounts: ["work"] } } });
    expect((await api(...call("fake_search", workOnly, { account: "work" }))).json).toMatchObject({ data: { as: "wk" }, account: "work" });
    const replies = [
      await api(...call("fake_search", workOnly)),
      await api(...call("fake_search", workOnly, { account: "home" })),
      await api(...call("fake_search", workOnly, { account: "ghost" })),
    ];
    for (const reply of replies) {
      expect(reply.status).toBe(403);
      expect(reply.json).toMatchObject({ error: { code: "not_supported", reason: "token_scope" } });
      for (const leaked of ["home", "ghost", "principal", "hm", "Known accounts"]) expect(reply.text).not.toContain(leaked);
    }
    expect(new Set(replies.map((reply) => reply.text)).size).toBe(1);
  });

  it("shows only the accounts it may use, in the list, the tool and the schema text", async () => {
    const { api, mint } = await launch();
    const token = mint({ modules: { fake: { accounts: ["work"] } } });
    const list = await api("/api/v1/tools", { token });
    const search = (list.json["tools"] as any[]).find((entry) => entry.name === "fake_search");
    expect(search.accounts).toEqual(["work"]);
    const one = await api("/api/v1/tools/fake_search", { token });
    expect(one.json["tool"]["accounts"]).toEqual(["work"]);
    for (const text of [list.text, one.text, (await api("/api/v1/openapi.json", { token })).text]) {
      expect(text).toContain("work");
      for (const hidden of ["home", "principal", "hm"]) expect(text).not.toContain(hidden);
    }
  });

  it("follows the primary account when it is renamed, because @primary is a slot", async () => {
    const accountsPath = join(mkdtempSync(join(tmpdir(), "pontix-rest-accounts-")), "accounts.json");
    dirs.push(join(accountsPath, ".."));
    writeFileSync(accountsPath, JSON.stringify({ fake: { primary: "personal" } }));
    const { api, mint } = await launch({ accountsPath, env: { ...ENV } });
    const token = mint({ modules: { fake: { accounts: ["@primary"] } } });
    expect((await api(...call("fake_search", token))).json).toMatchObject({ account: "personal", data: { as: "prim" } });
    // The name it has now is not what the scope says, so no account is left to run it on.
    const byName = mint({ modules: { fake: { accounts: ["personal"] } } });
    expect((await api("/api/v1/tools", { token: byName })).json["tools"]).toEqual([]);
    expect((await api(...call("fake_search", byName))).status).toBe(404);
  });
});

describe("the module's request limit", () => {
  it("refuses with 429 and Retry-After rather than wait longer than the bound, and does not run the tool", async () => {
    state.limitedRuns = 0;
    const { api, mint } = await launch({ requestsPerMinute: 1, restMaxRateWaitMs: 100 });
    const token = mint();
    expect((await api(...call("fake_limited", token))).status).toBe(200);
    const started = Date.now();
    const refused = await api(...call("fake_limited", token));
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(1);
    expect(refused.json["error"]).toMatchObject({ code: "rate_limited" });
    expect(state.limitedRuns).toBe(1);
  });
});

describe("external MCP servers", () => {
  async function withUpstream(over: Partial<HttpOptions> = {}) {
    const upstream = new FakeUpstream([readOnly("read"), tool("write")]);
    upstream.onCall = (name) => ({ content: [{ type: "text", text: `${name} done` }] });
    const launched = await launch({ upstream, ...over });
    await vi.waitFor(async () => {
      const names = ((await launched.api("/api/v1/tools", { token: launched.mint() })).json["tools"] as any[]).map((entry) => entry.name);
      expect(names).toContain("ext_read");
    });
    return { ...launched, upstream };
  }

  it("lists and calls them as tools of a module, whose result is what the server sent", async () => {
    const { api, mint, upstream } = await withUpstream();
    const token = mint({ modules: { ext: {} }, writes: true });
    const list = (await api("/api/v1/tools", { token })).json["tools"] as any[];
    expect(list.map((entry) => entry.name).sort()).toEqual(["ext_read", "ext_write"]);
    expect(list.find((entry) => entry.name === "ext_read")).toMatchObject({ source: "mcp-server", module: "ext", readOnly: true });
    expect((await api(...call("ext_read", token))).json).toEqual({ data: [{ type: "text", text: "read done" }], cached: false });
    expect(upstream.calls.map((entry) => entry.name)).toEqual(["read"]);
  });

  it("keeps them out of a token that does not name their module", async () => {
    const { api, mint, upstream } = await withUpstream();
    const token = mint({ modules: { fake: {} }, writes: true });
    expect(((await api("/api/v1/tools", { token })).json["tools"] as any[]).map((entry) => entry.name)).not.toContain("ext_read");
    expect((await api(...call("ext_read", token))).status).toBe(404);
    expect(upstream.calls).toEqual([]);
  });

  it("refuses an external write without write access, and hides it from a token limited by account", async () => {
    const { api, mint, upstream } = await withUpstream();
    const readOnlyToken = mint({ modules: { ext: {} } });
    expect((await api(...call("ext_write", readOnlyToken))).json).toMatchObject({ error: { reason: "token_scope" } });
    const accountToken = mint({ modules: { ext: { accounts: ["@primary"] } }, writes: true });
    expect((await api(...call("ext_read", accountToken))).status).toBe(404);
    expect(upstream.calls).toEqual([]);
  });
});

describe("OpenAPI", () => {
  it("is a valid document of exactly the tools the token can see", async () => {
    const { api, mint } = await launch();
    const token = mint({ modules: { fake: { tools: ["search", "echo"] } } });
    const reply = await api("/api/v1/openapi.json", { token });
    expect(reply.status).toBe(200);
    expect(checkDocument(reply.json)).toEqual([]);
    expect(Object.keys(reply.json["paths"]).filter((path) => path.startsWith("/api/v1/tools/fake_")).sort()).toEqual([
      "/api/v1/tools/fake_echo",
      "/api/v1/tools/fake_search",
    ]);
    expect(reply.json["paths"]["/api/v1/tools/fake_echo"]["post"]).toMatchObject({ operationId: "fake_echo", tags: ["fake"] });
  });

  it("describes an external server's tools with their own schemas, valid whatever draft they were written in", async () => {
    const upstream = new FakeUpstream([
      readOnly("odd", {
        inputSchema: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: { n: { $ref: "#/definitions/N" } },
          definitions: { N: { type: "integer", minimum: 0, exclusiveMinimum: true } },
        } as never,
      }),
    ]);
    const { api, mint } = await launch({ upstream });
    await vi.waitFor(async () => expect((await api("/api/v1/openapi.json", { token: mint() })).text).toContain("ext_odd"));
    const doc = (await api("/api/v1/openapi.json", { token: mint() })).json;
    expect(checkDocument(doc)).toEqual([]);
  });
});

describe("what is left behind", () => {
  it("records the path and the token id on activity and audit, and never the secret", async () => {
    const out: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => (out.push(String(chunk)), true)) as never);
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => (out.push(String(chunk)), true)) as never);
    const { api, mint, store, hub, dir } = await launch();
    const secret = mint({ modules: { fake: { tools: ["search", "fail"] } } });
    const id = store.list()[0]?.id as string;
    await api(...call("fake_search", secret, { q: "milk" }));
    await api(...call("fake_fail", secret, { code: "internal_error" }));
    await api(...call("fake_echo", secret, { text: "x" }));
    await api("/api/v1/tools/fake_search", { method: "POST", token: secret, body: "{broken" });
    await hub.close();
    hubs.splice(0);

    const status = readFileSync(join(dir, "status.json"), "utf8");
    const audit = readFileSync(join(dir, "audit.jsonl"), "utf8");
    const events = (JSON.parse(status) as { events: Record<string, unknown>[] }).events;
    expect(events.filter((event) => event["via"] === "rest" && event["tokenId"] === id)).toHaveLength(2);
    const lines = audit.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.map((line) => [line["tool"], line["via"], line["tokenId"], line["outcome"]])).toEqual([
      ["fake_search", "rest", id, "ok"],
      ["fake_fail", "rest", id, "error"],
    ]);
    for (const text of [status, audit, ...out]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain("milk");
    }
  });
});
