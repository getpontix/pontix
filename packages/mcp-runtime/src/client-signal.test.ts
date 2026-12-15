import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { defineAdapter, defineTool, type AdapterSession } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { serveHttp, type HttpHub } from "./http.js";
import { StatusReporter, cleanClientName, type StatusReport } from "./report.js";

/**
 * The signal the panel's first-run guide waits for: an authenticated MCP client
 * that really completed the handshake. Driven through real clients over a real
 * socket, because what counts is what the transport accepted.
 */

const TOKEN = "0123456789abcdef0123456789abcdef";
type SdkTransport = Parameters<Client["connect"]>[0];

const adapter = defineAdapter<AdapterSession>({
  id: "fake",
  displayName: "Fake",
  homepage: "https://example.test",
  sourceKind: "private_api",
  category: "other",
  credentials: { fields: [] },
  tools: [
    defineTool({
      name: "ping",
      description: "Answers.",
      input: z.object({}),
      readOnly: true,
      async execute() {
        return { ok: true };
      },
    }),
  ],
  async createSession() {
    return { async healthcheck() {}, async close() {} };
  },
});

let dir: string;
let statusFile: string;
let hub: HttpHub;
let base: string;
const clients: Client[] = [];

const report = (): StatusReport => JSON.parse(readFileSync(statusFile, "utf8")) as StatusReport;

async function connect(name: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }): Promise<Client> {
  const client = new Client({ name, version: "1.2.3" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } });
  await client.connect(transport as unknown as SdkTransport);
  clients.push(client);
  return client;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pontix-clients-"));
  statusFile = join(dir, "status.json");
  hub = await serveHttp([adapter], { env: {}, port: 0, token: TOKEN, statusFile });
  const address = await hub.listen();
  base = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the client signal in the status report", () => {
  it("is present from the start, saying nobody has connected, so an older server can be told apart", () => {
    expect(report().clients).toEqual({ count: 0 });
  });

  it("counts an authenticated client that completes the handshake, with the name it gave", async () => {
    const before = Date.now();
    await connect("claude-code");
    const { clients: seen } = report();
    expect(seen?.count).toBe(1);
    expect(seen?.lastName).toBe("claude-code");
    expect(seen?.lastAt).toBeGreaterThanOrEqual(before);
  });

  it("counts each client that connects, and keeps the latest name", async () => {
    await connect("first");
    await connect("second");
    expect(report().clients).toMatchObject({ count: 2, lastName: "second" });
  });

  it("does not count a health check", async () => {
    const answer = await fetch(`${base}/health`);
    expect(answer.status).toBe(200);
    expect(report().clients).toEqual({ count: 0 });
  });

  it("does not count a refused connection (no token, wrong token)", async () => {
    expect((await fetch(`${base}/mcp`, { method: "POST" })).status).toBe(401);
    await expect(connect("intruder", { authorization: "Bearer nope" })).rejects.toBeDefined();
    await expect(connect("intruder", {})).rejects.toBeDefined();
    expect(report().clients).toEqual({ count: 0 });
  });

  it("does not count a request that never completes the handshake", async () => {
    const answer = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(answer.ok).toBe(false);
    expect(report().clients).toEqual({ count: 0 });
  });

  it("keeps the name bounded and free of control characters, and records nothing else about the client", async () => {
    await connect(`x‮${"y".repeat(500)}\n`);
    const { clients: seen } = report();
    expect(seen?.lastName).toHaveLength(64);
    expect(seen?.lastName).not.toMatch(/[\u0000-\u001f‮]/);
    expect(Object.keys(seen ?? {}).sort()).toEqual(["count", "lastAt", "lastName"]);
    // Neither the token nor an address is anywhere in the file.
    const text = readFileSync(statusFile, "utf8");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(base);
    expect(text).not.toContain("127.0.0.1");
  });
});

describe("a reporter used directly", () => {
  it("leaves out a name that is not a usable string", () => {
    const path = join(dir, "direct.json");
    const reporter = new StatusReporter(path);
    reporter.clientConnected(42);
    expect((JSON.parse(readFileSync(path, "utf8")) as StatusReport).clients).toMatchObject({ count: 1 });
    expect((JSON.parse(readFileSync(path, "utf8")) as StatusReport).clients).not.toHaveProperty("lastName");
  });

  it("cleans names the same way the panel does", () => {
    expect(cleanClientName("  a \u0000 b  ")).toBe("a b");
    expect(cleanClientName("")).toBeUndefined();
  });
});
