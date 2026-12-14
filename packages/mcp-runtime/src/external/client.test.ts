import { fileURLToPath } from "node:url";
import { PontixError } from "@pontix/core";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_TOOL_PAGES, UpstreamClient, scrubSecrets, type UpstreamClientOptions } from "./client.js";

const tool = (name: string, extra: Partial<Tool> = {}): Tool => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object", properties: {} },
  ...extra,
});

interface FakeOptions {
  readonly pages?: readonly (readonly Tool[])[];
  readonly onCall?: (name: string, args: unknown) => CallToolResult | Promise<CallToolResult>;
  readonly listChanged?: boolean;
  /** Pages forever, to prove the cap. */
  readonly endless?: boolean;
}

interface SetupOptions extends Partial<UpstreamClientOptions> {
  /** Makes the client's transport reject every tools/call send with this error. */
  readonly failCallsWith?: Error;
}

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close().catch(() => undefined)));
});

/** A real SDK server on the other end of an in-memory pipe. */
async function setup(fake: FakeOptions = {}, { failCallsWith, ...options }: SetupOptions = {}) {
  const server = new Server(
    { name: "fake-upstream", version: "9.9.9" },
    { capabilities: { tools: { listChanged: fake.listChanged ?? false } } },
  );
  const pages = fake.pages ?? [[tool("a")]];
  server.setRequestHandler(ListToolsRequestSchema, (request) => {
    const index = request.params?.cursor === undefined ? 0 : Number(request.params.cursor);
    if (fake.endless === true) return { tools: [tool(`t${index}`)], nextCursor: String(index + 1) };
    const next = index + 1 < pages.length ? String(index + 1) : undefined;
    return { tools: [...(pages[index] ?? [])], ...(next === undefined ? {} : { nextCursor: next }) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    fake.onCall === undefined
      ? { content: [{ type: "text", text: "ok" }] }
      : fake.onCall(request.params.name, request.params.arguments),
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  if (failCallsWith !== undefined) {
    const send = clientSide.send.bind(clientSide);
    clientSide.send = (message, sendOptions) =>
      "method" in message && message.method === "tools/call" ? Promise.reject(failCallsWith) : send(message, sendOptions);
  }
  const client = new UpstreamClient(() => clientSide, { serverId: "dokploy", ...options });
  open.push(client, server);
  return { client, server };
}

async function rejection(promise: Promise<unknown>): Promise<PontixError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PontixError);
    return error as PontixError;
  }
  throw new Error("expected a rejection");
}

describe("connect", () => {
  it("returns the upstream's own name and version", async () => {
    const { client } = await setup();
    expect(await client.connect()).toEqual({ name: "fake-upstream", version: "9.9.9" });
  });

  it("maps a server that never answers to upstream_unavailable", async () => {
    const [clientSide] = InMemoryTransport.createLinkedPair(); // nobody on the other end
    const client = new UpstreamClient(() => clientSide, { serverId: "dokploy", connectTimeoutMs: 30 });
    open.push(client);
    const error = await rejection(client.connect());
    expect(error.code).toBe("upstream_unavailable");
    expect(error.adapterId).toBe("dokploy");
  });

  it("does not also report a failed handshake as a drop", async () => {
    let drops = 0;
    const [clientSide] = InMemoryTransport.createLinkedPair();
    const client = new UpstreamClient(() => clientSide, {
      serverId: "dokploy",
      connectTimeoutMs: 30,
      onClose: () => drops++,
    });
    open.push(client);
    await rejection(client.connect());
    expect(drops).toBe(0);
  });
});

describe("listTools", () => {
  it("follows nextCursor across every page", async () => {
    const { client } = await setup({ pages: [[tool("a")], [tool("b")], [tool("c"), tool("d")]] });
    await client.connect();
    expect((await client.listTools()).map((t) => t.name)).toEqual(["a", "b", "c", "d"]);
  });

  it("stops a server that pages forever", async () => {
    const { client } = await setup({ endless: true });
    await client.connect();
    const error = await rejection(client.listTools());
    expect(error.code).toBe("upstream_changed");
    expect(error.message).toContain(String(MAX_TOOL_PAGES));
  });

  it("passes annotations through exactly as given, never upgrading readOnlyHint", async () => {
    const annotations = { destructiveHint: true, idempotentHint: false };
    const { client } = await setup({
      pages: [[tool("plain"), tool("hinted", { annotations }), tool("ro", { annotations: { readOnlyHint: true } })]],
    });
    await client.connect();
    const [plain, hinted, ro] = await client.listTools();
    expect(plain?.annotations).toBeUndefined();
    expect(hinted?.annotations).toEqual(annotations);
    expect(hinted?.annotations).not.toHaveProperty("readOnlyHint");
    expect(ro?.annotations).toEqual({ readOnlyHint: true });
  });
});

describe("callTool", () => {
  it("forwards the name and arguments and returns the result", async () => {
    const seen: unknown[] = [];
    const { client } = await setup({
      onCall: (name, args) => {
        seen.push(name, args);
        return { content: [{ type: "text", text: "done" }] };
      },
    });
    await client.connect();
    const result = await client.callTool("project-all", { limit: 3 }, { mayWrite: false });
    expect(seen).toEqual(["project-all", { limit: 3 }]);
    expect(result.content).toEqual([{ type: "text", text: "done" }]);
  });

  it("maps isError to upstream_unavailable with the text cut short", async () => {
    const { client } = await setup({
      onCall: () => ({ isError: true, content: [{ type: "text", text: "x".repeat(2000) }] }),
    });
    await client.connect();
    const error = await rejection(client.callTool("t", {}, { mayWrite: false }));
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message.length).toBeLessThan(700);
  });

  it("maps JSON-RPC -32602 to invalid_input", async () => {
    const { client } = await setup({
      onCall: () => {
        throw new McpError(ErrorCode.InvalidParams, "limit must be a number");
      },
    });
    await client.connect();
    const error = await rejection(client.callTool("t", {}, { mayWrite: true }));
    expect(error.code).toBe("invalid_input");
  });

  it("maps a reply that breaks the protocol to upstream_changed", async () => {
    // The SDK server would refuse to send a bad tools/call result, so the bad
    // reply comes from a list page: `tools` must be an array.
    const { client, server } = await setup();
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: "nope" }) as unknown as { tools: Tool[] });
    await client.connect();
    const error = await rejection(client.listTools());
    expect(error.code).toBe("upstream_changed");
  });

  it("calls a timed-out write outcome_unknown and a timed-out read upstream_unavailable", async () => {
    const hang = () => new Promise<CallToolResult>(() => undefined);
    const { client } = await setup({ onCall: hang }, { callTimeoutMs: 40 });
    await client.connect();
    const write = await rejection(client.callTool("t", {}, { mayWrite: true }));
    const read = await rejection(client.callTool("t", {}, { mayWrite: false }));
    expect(write.code).toBe("outcome_unknown");
    expect(read.code).toBe("upstream_unavailable");
  });

  it("calls a transport failure on a write outcome_unknown, and on a read upstream_unavailable", async () => {
    const { client } = await setup({}, { failCallsWith: new Error("socket reset") });
    await client.connect();
    const write = await rejection(client.callTool("t", {}, { mayWrite: true }));
    const read = await rejection(client.callTool("t", {}, { mayWrite: false }));
    expect(write.code).toBe("outcome_unknown");
    expect(read.code).toBe("upstream_unavailable");
  });

  it("maps HTTP refusals the same for reads and writes, and other statuses by whether the call writes", async () => {
    const cases: readonly [number, boolean, string][] = [
      [401, true, "auth_failed"],
      [403, false, "auth_failed"],
      [429, true, "rate_limited"],
      [502, true, "outcome_unknown"],
      [502, false, "upstream_unavailable"],
    ];
    for (const [status, mayWrite, code] of cases) {
      const { client } = await setup({}, { failCallsWith: new StreamableHTTPError(status, "nope") });
      await client.connect();
      const error = await rejection(client.callTool("t", {}, { mayWrite }));
      expect([status, mayWrite, error.code]).toEqual([status, mayWrite, code]);
      expect(error.upstreamStatus).toBe(status);
    }
  });

  it("sends nothing on a connection that is not up, and says the write did not run", async () => {
    const { client, server } = await setup();
    await client.connect();
    await server.close();
    const write = await rejection(client.callTool("t", {}, { mayWrite: true }));
    expect(write.code).toBe("upstream_unavailable");

    const never = new UpstreamClient(() => InMemoryTransport.createLinkedPair()[0], { serverId: "dokploy" });
    expect((await rejection(never.callTool("t", {}, { mayWrite: true }))).code).toBe("upstream_unavailable");
  });

  it("scrubs configured secrets out of upstream error text", async () => {
    const { client } = await setup(
      { onCall: () => ({ isError: true, content: [{ type: "text", text: "bad key s3cr3t-token, retry" }] }) },
      { secrets: ["s3cr3t-token"] },
    );
    await client.connect();
    const error = await rejection(client.callTool("t", {}, { mayWrite: false }));
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("s3cr3t-token");
  });
});

describe("scrubSecrets", () => {
  it("replaces every occurrence, the longest secret first, and ignores empty ones", () => {
    expect(scrubSecrets("a abc a", ["a", "abc", ""])).toBe("[redacted] [redacted] [redacted]");
    // A secret that matches the marker's own letters must not eat into it.
    expect(scrubSecrets("key red", ["key", "red"])).toBe("[redacted] [redacted]");
    expect(scrubSecrets("a.b", ["a.b"])).toBe("[redacted]");
    expect(scrubSecrets("axb", ["a.b"])).toBe("axb");
    expect(scrubSecrets("abc", ["a", "abc"])).toBe("[redacted]");
  });
});

describe("onToolsChanged", () => {
  it("fires when the upstream announces a change, and stops after unsubscribe", async () => {
    const { client, server } = await setup({ listChanged: true });
    await client.connect();
    let fired = 0;
    const stop = client.onToolsChanged(() => fired++);
    await server.sendToolListChanged();
    await new Promise((r) => setTimeout(r, 20));
    expect(fired).toBe(1);
    stop();
    await server.sendToolListChanged();
    await new Promise((r) => setTimeout(r, 20));
    expect(fired).toBe(1);
  });
});

describe("close and onClose", () => {
  it("is idempotent and does not report its own close as a drop", async () => {
    let drops = 0;
    const { client } = await setup({}, { onClose: () => drops++ });
    await client.connect();
    await client.close();
    await client.close();
    expect(drops).toBe(0);
  });

  it("reports a connection that ends by itself", async () => {
    let drops = 0;
    const { client, server } = await setup({}, { onClose: () => drops++ });
    await client.connect();
    await server.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(drops).toBe(1);
  });

  it("can be closed before it ever connected", async () => {
    const { client } = await setup();
    await expect(client.close()).resolves.toBeUndefined();
  });
});

describe("a real stdio server", () => {
  it("connects, lists and calls end to end", async () => {
    const script = fileURLToPath(new URL("./fixtures/echo-server.mjs", import.meta.url));
    const client = new UpstreamClient(
      () => new StdioClientTransport({ command: process.execPath, args: [script], stderr: "pipe" }),
      { serverId: "echo" },
    );
    open.push(client);
    expect(await client.connect()).toEqual({ name: "echo-fixture", version: "1.2.3" });
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true });
    const result = await client.callTool("echo", { text: "hello" }, { mayWrite: false });
    expect(result.content).toEqual([{ type: "text", text: "hello" }]);
    await client.close();
  });
});
