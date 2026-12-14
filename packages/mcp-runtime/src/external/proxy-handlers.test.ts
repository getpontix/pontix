import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { installProxyHandlers, type ProxySource } from "./proxy-handlers.js";

/**
 * The seam into the SDK, tested where it can fail: these are the tests that
 * break, loudly, when a new SDK changes what `installProxyHandlers` relies on.
 */

const remote: Tool = {
  name: "remote_get",
  description: "Get one.",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

const source = (calls: unknown[] = []): ProxySource => ({
  definitions: () => [remote],
  has: (name) => name === remote.name,
  call: async (name, args): Promise<CallToolResult> => {
    calls.push({ name, args });
    return { content: [{ type: "text", text: "from the proxy" }] };
  },
});

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close().catch(() => undefined)));
});

async function attach(server: McpServer): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  open.push(client, server);
  return client;
}

const connectorTool = (server: McpServer) =>
  server.registerTool("local_ping", { description: "Ping.", inputSchema: z.object({}) }, async () => ({
    content: [{ type: "text", text: "pong" }],
  }));

describe("the SDK as approach (b) found it", () => {
  it("rejects a raw JSON Schema in registerTool, which is why proxied tools are not registered there", () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    expect(() =>
      server.registerTool("raw", { inputSchema: { type: "object", properties: {} } as never }, (async () => ({ content: [] })) as never),
    ).toThrow();
  });

  it("installs its tool handlers lazily and keeps them where the wrapper looks", () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    const handlers = () => (server.server as unknown as { _requestHandlers: Map<string, unknown> })._requestHandlers;
    expect(handlers().has("tools/list")).toBe(false);
    connectorTool(server);
    expect(handlers()).toBeInstanceOf(Map);
    expect(handlers().has("tools/list")).toBe(true);
    expect(handlers().has("tools/call")).toBe(true);
  });

  it("still accepts registerTool once the handlers are wrapped", () => {
    // McpServer asserts that no handler exists when it installs its own. The
    // wrapper forces that installation first, so a later registerTool must not trip it.
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    installProxyHandlers(server, source());
    expect(() => connectorTool(server)).not.toThrow();
  });
});

describe("installProxyHandlers", () => {
  it("serves the proxied tool with the upstream's schema untouched, before any connector tool is registered", async () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    installProxyHandlers(server, source());
    const client = await attach(server);
    const { tools } = await client.listTools();
    expect(tools).toEqual([remote]);
  });

  it("serves it with no connector tool at all, and after one registered later", async () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    installProxyHandlers(server, source());
    const client = await attach(server);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["remote_get"]);
    connectorTool(server);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(["local_ping", "remote_get"]);
  });

  it("serves it next to connector tools registered before it was installed", async () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    connectorTool(server);
    installProxyHandlers(server, source());
    const client = await attach(server);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(["local_ping", "remote_get"]);
  });

  it("answers a proxied name itself and leaves every other call to McpServer", async () => {
    const calls: unknown[] = [];
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    connectorTool(server);
    installProxyHandlers(server, source(calls));
    const client = await attach(server);

    const proxied = await client.callTool({ name: "remote_get", arguments: { id: "1" } });
    expect(proxied.content).toEqual([{ type: "text", text: "from the proxy" }]);
    expect(calls).toEqual([{ name: "remote_get", args: { id: "1" } }]);

    const native = await client.callTool({ name: "local_ping", arguments: {} });
    expect(native.content).toEqual([{ type: "text", text: "pong" }]);
    expect(calls).toHaveLength(1);

    const missing = await client.callTool({ name: "nobody", arguments: {} });
    expect(missing.isError).toBe(true);
  });

  it("lists a name once when a connector tool and a proxied one share it", async () => {
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    server.registerTool("remote_get", { description: "Local one.", inputSchema: z.object({}) }, async () => ({ content: [] }));
    installProxyHandlers(server, source());
    const client = await attach(server);
    const { tools } = await client.listTools();
    expect(tools.filter((t) => t.name === "remote_get")).toHaveLength(1);
    expect(tools.find((t) => t.name === "remote_get")?.description).toBe("Local one.");
  });

  it("sends tools/list_changed when the host asks, and the client sees the new list", async () => {
    let tools: Tool[] = [remote];
    const server = new McpServer({ name: "pontix", version: "0.0.0" });
    installProxyHandlers(server, { ...source(), definitions: () => tools });
    const client = await attach(server);
    let notified = 0;
    const { ToolListChangedNotificationSchema } = await import("@modelcontextprotocol/sdk/types.js");
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      notified++;
    });
    tools = [remote, { ...remote, name: "remote_other" }];
    await server.sendToolListChanged();
    await expect.poll(() => notified).toBe(1);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["remote_get", "remote_other"]);
  });
});
