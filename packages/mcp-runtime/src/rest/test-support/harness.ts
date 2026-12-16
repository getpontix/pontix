import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiTokenStore,
  PontixError,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterSession,
  type ApiTokenScope,
  type PontixErrorCode,
} from "@pontix/core";
import { z } from "zod";
import { FakeUpstream, fakeSupervisors, stdioConfig } from "../../external/test-support/fake-upstream.js";
import { serveHttp, type HttpHub, type HttpOptions } from "../../http.js";

/** A real hub on a real socket with an API token store, for the tests of the REST API. */

interface Session extends AdapterSession {
  readonly who: string;
}

export const state = { limitedRuns: 0 };

export function fake(): Adapter<AdapterSession> {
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


export const ENV = { PONTIX_FAKE_PASSWORD: "prim", PONTIX_FAKE_PASSWORD__WORK: "wk", PONTIX_FAKE_PASSWORD__HOME: "hm" };
export const MCP_TOKEN = "0123456789abcdef0123456789abcdef";

const dirs: string[] = [];
const hubs: HttpHub[] = [];
/** For an `afterEach`: closes every hub started and removes every folder made. */
export async function cleanup(): Promise<void> {
  await Promise.all(hubs.splice(0).map((hub) => hub.close().catch(() => undefined)));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A folder that is removed by `cleanup`. */
export function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A hub that `cleanup` closes, for a test that makes its own. */
export function track(hub: HttpHub): void {
  hubs.push(hub);
}

export interface Launched {
  readonly hub: HttpHub;
  readonly port: number;
  readonly dir: string;
  readonly store: ApiTokenStore;
  mint(scope?: unknown, expiresAt?: Date): string;
  api(path: string, init?: ApiInit): Promise<Reply>;
}

export interface ApiInit {
  readonly method?: string;
  readonly token?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string | object;
  readonly json?: boolean;
}

export interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly text: string;
  readonly json: Record<string, any>;
}

export async function launch(over: Partial<HttpOptions> & { upstream?: FakeUpstream; adapters?: Adapter<AdapterSession>[] } = {}): Promise<Launched> {
  const dir = scratch("pontix-rest-");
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

