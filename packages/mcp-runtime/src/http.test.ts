import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { defineAdapter, defineTool, type Adapter, type AdapterSession } from "@conduit/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { serveHttp, type HttpHub } from "./http.js";

/**
 * Driven through real MCP clients over real sockets, on both transports.
 *
 * The reason is the same one the stdio tests give: what matters is what a
 * client actually sees. And here there is a second reason — the two clients
 * worth reaching speak different transports. Alexa+ asks for streamable HTTP;
 * Home Assistant's MCP integration speaks SSE. A test that exercised only one
 * would pass while the other could not connect at all.
 */
const ENV = { CONDUIT_FAKE_TOKEN: "token-value" } as const;
const TOKEN = "0123456789abcdef0123456789abcdef";

interface FakeSession extends AdapterSession {
  readonly calls: { search: number };
}

/** Counts logins, so a second client can be shown not to cause one. */
let sessionsCreated = 0;

function buildAdapter(): Adapter<FakeSession> {
  const calls = { search: 0 };
  const search = defineTool<FakeSession, z.ZodObject<{ query: z.ZodString }>>({
    name: "search_items",
    description: "Search items by free text.",
    input: z.object({ query: z.string().min(1).describe("What to look for") }),
    readOnly: true,
    async execute(session) {
      session.calls.search += 1;
      return { hits: session.calls.search };
    },
  });

  return defineAdapter<FakeSession>({
    id: "fake",
    displayName: "Fake",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        {
          name: "token",
          env: "CONDUIT_FAKE_TOKEN",
          description: "Token for the fake service",
          secret: true,
          required: true,
        },
      ],
    },
    tools: [search],
    async createSession() {
      sessionsCreated += 1;
      return { calls, async healthcheck() {}, async close() {} };
    },
  });
}

let hub: HttpHub;
let base: string;
const clients: Client[] = [];

async function start(options: { token?: string } = {}): Promise<void> {
  sessionsCreated = 0;
  hub = await serveHttp([buildAdapter()], {
    // `env` is a copy: the runtime scrubs the credentials it resolves, and a
    // shared object would leave the second test with nothing to resolve.
    env: { ...ENV },
    port: 0,
    ...options,
  });
  const address = await hub.listen();
  base = `http://127.0.0.1:${address.port}`;
}

/**
 * The SDK's client transports declare `sessionId` as `string | undefined`
 * while its own `Transport` interface wants `sessionId?: string`, which under
 * `exactOptionalPropertyTypes` are different types. Both are the SDK's and both
 * describe the same object. Cast here rather than relaxing the setting, which
 * has caught real defects in this repository.
 */
type SdkTransport = Parameters<Client["connect"]>[0];

/** A client over the current spec's transport. */
async function overStreamable(headers?: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "e2e-http", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    ...(headers === undefined ? {} : { requestInit: { headers } }),
  });
  await client.connect(transport as unknown as SdkTransport);
  clients.push(client);
  return client;
}

/** A client over the transport Home Assistant speaks. */
async function overSse(): Promise<Client> {
  const client = new Client({ name: "e2e-sse", version: "0.0.0" });
  const transport = new SSEClientTransport(new URL(`${base}/sse`));
  await client.connect(transport as unknown as SdkTransport);
  clients.push(client);
  return client;
}

beforeEach(async () => {
  await start();
});

afterEach(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  clients.length = 0;
  await hub.close();
});

describe("serving MCP over HTTP", () => {
  it("answers a real client over streamable HTTP, which is what Alexa+ asks for", async () => {
    const client = await overStreamable();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(["conduit_status", "fake_search_items"]);
  });

  it("answers a real client over SSE, which is what Home Assistant speaks", async () => {
    // The whole point of carrying two transports: dropping this one would mean
    // no voice control from a homelab, which is the case that motivated it.
    const client = await overSse();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toContain("fake_search_items");
  });

  it("runs a tool and returns the mapped result", async () => {
    const client = await overStreamable();

    const result = await client.callTool({ name: "fake_search_items", arguments: { query: "milk" } });

    expect(JSON.parse((result.content as { text: string }[])[0]?.text ?? "{}")).toEqual({ hits: 1 });
  });

  it("logs in once, however many clients connect", async () => {
    // The reason modules start before any transport exists. Building a server
    // per connection is cheap; logging in per connection would be slow and
    // rude to the upstream.
    await overStreamable();
    await overSse();
    await overStreamable();

    expect(sessionsCreated).toBe(1);
  });

  it("keeps two clients on separate sessions", async () => {
    const first = await overStreamable();
    const second = await overSse();

    expect((await first.listTools()).tools.length).toBeGreaterThan(0);
    expect((await second.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("refuses a session id it never issued, instead of quietly opening a new one", async () => {
    // A silent new session looks like a working reconnect and loses whatever
    // state the client thought it had.
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-session-id": "made-up" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(404);
  });

  it("refuses a Host header it does not answer to", async () => {
    // DNS rebinding: a page in a browser on the same network can be made to
    // resolve a name it controls to this address and then talk to the hub as
    // if it were the page's own origin. The Host check is what stops it.
    //
    // Sent with `node:http`, not `fetch`: undici silently drops a `host`
    // header, so a fetch-based version of this test never sent the thing it
    // was asserting about and passed against a hub with the protection off.
    const status = await rawPost("/mcp", {
      host: "attacker.example",
      "content-type": "application/json",
      // Both types, or the transport answers 406 on Accept before it ever
      // looks at Host.
      accept: "application/json, text/event-stream",
    });

    expect(status.code).toBe(403);
    expect(status.body).toContain("Invalid Host header");
  });

  it("reports liveness without a credential", async () => {
    const response = await fetch(`${base}/health`);

    expect(response.status).toBe(200);
    expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
  });
});

describe("the front door, when there is one", () => {
  beforeEach(async () => {
    await hub.close();
    await start({ token: TOKEN });
  });

  it("refuses a request with no bearer token", async () => {
    // Anything that reaches this port can otherwise read the accounts these
    // connectors are logged into.
    expect((await fetch(`${base}/mcp`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${base}/sse`)).status).toBe(401);
  });

  it("refuses a wrong token", async () => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${"f".repeat(32)}` },
    });

    expect(response.status).toBe(401);
  });

  it("admits a client that carries the token", async () => {
    const client = await overStreamable({ authorization: `Bearer ${TOKEN}` });

    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("still answers liveness, because a tunnel should not need the secret", async () => {
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});

/** A request with headers exactly as given, including ones fetch refuses to send. */
async function rawPost(
  path: string,
  headers: Record<string, string>,
): Promise<{ code: number; body: string }> {
  const { request } = await import("node:http");
  const address = hub.server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  return await new Promise((done, fail) => {
    const call = request(
      { host: "127.0.0.1", port, path, method: "POST", headers },
      (response) => {
        let body = "";
        response.on("data", (chunk) => (body += String(chunk)));
        response.on("end", () => done({ code: response.statusCode ?? 0, body }));
      },
    );
    call.on("error", fail);
    call.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  });
}
