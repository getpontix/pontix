import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * How proxied tools reach a client: approach (b), issue #176 Decision 1.
 *
 * Approach (a), registering through `McpServer.registerTool`, is closed. In
 * SDK 1.32 `registerTool` takes zod only (a raw JSON Schema throws in
 * `getZodSchemaObject`), and `tools/list` rebuilds every `inputSchema` from that
 * zod object with `toJsonSchemaCompat`. `RegisteredTool` has no field that
 * overrides the schema it reports (`_meta` is carried next to it, not instead
 * of it), so the only way through (a) is `z.fromJSONSchema`, a round trip that
 * cannot promise to hand a client the schema the upstream gave.
 *
 * So connector tools keep going through `McpServer`, and the two handlers it
 * installs for `tools/list` and `tools/call` are wrapped: the list gets the
 * proxied definitions appended, and a call to a proxied name is answered here
 * while anything else goes on to `McpServer`. The proxied tools are not
 * registered anywhere. They are read from `source` at the moment of each
 * request, so a change to them needs only a `tools/list_changed`.
 *
 * `McpServer` installs its handlers lazily, on the first `registerTool`, and
 * asserts that none exists yet. Installing ours first would make the next
 * `registerTool` throw; wrapping after would miss a server with no tool at all.
 * So the native handlers are forced into place, then wrapped, which is correct
 * whatever order tools are registered in and with no connector tool at all.
 */

export interface ProxySource {
  /** The proxied tools now, as definitions to list. */
  readonly definitions: () => readonly Tool[];
  /** Whether this name is a proxied tool now. */
  readonly has: (name: string) => boolean;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
}

type Handler = (request: unknown, extra: unknown) => unknown;

const LIST = "tools/list";
const CALL = "tools/call";

/**
 * The SDK's installed handler for one method.
 *
 * The one place this file touches a private field. The SDK has no way to ask
 * for the handler it installed, and wrapping needs it. Kept in one function,
 * and `proxy-handlers.test.ts` fails loudly if the field or the lazy
 * installation ever changes, which is the signal to revisit approach (a).
 */
function installedHandler(server: McpServer, method: string): Handler {
  const handlers = (server.server as unknown as { _requestHandlers?: unknown })._requestHandlers;
  const handler = handlers instanceof Map ? (handlers.get(method) as Handler | undefined) : undefined;
  if (handler === undefined) {
    throw new Error(
      `The MCP SDK no longer exposes its ${method} handler the way proxy-handlers.ts expects; proxied tools cannot be served until it is updated.`,
    );
  }
  return handler;
}

/** Makes `McpServer` install its tool handlers now, however few tools it has. */
function forceNativeHandlers(server: McpServer): void {
  const handlers = (server.server as unknown as { _requestHandlers?: unknown })._requestHandlers;
  if (handlers instanceof Map && handlers.has(LIST) && handlers.has(CALL)) return;
  // Registered and removed again: the handlers stay, the tool does not.
  server.registerTool("pontix_handler_probe", { inputSchema: z.object({}) }, async () => ({ content: [] })).remove();
}

export function installProxyHandlers(server: McpServer, source: ProxySource): void {
  forceNativeHandlers(server);
  const native = { list: installedHandler(server, LIST), call: installedHandler(server, CALL) };

  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const listed = (await native.list(request, extra)) as { tools: Tool[] };
    // A connector's name wins a clash. The source already leaves such names out;
    // this keeps the list free of duplicates if the two ever disagree.
    const names = new Set(listed.tools.map((tool) => tool.name));
    return { ...listed, tools: [...listed.tools, ...source.definitions().filter((tool) => !names.has(tool.name))] };
  });

  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    if (!source.has(name)) return (await native.call(request, extra)) as CallToolResult;
    return source.call(name, args ?? {});
  });
}
