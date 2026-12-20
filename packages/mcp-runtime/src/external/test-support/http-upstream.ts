import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * A real Streamable HTTP MCP server on 127.0.0.1, for the tests of the remote
 * transport. Stateless: each request gets its own protocol server, as the SDK's
 * own examples do. It records every request it receives, so a test can prove
 * what was sent and, for a server that must never be reached, that nothing was.
 */

export interface ReceivedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

export interface HttpUpstreamOptions {
  /** Answers every request with this status and no MCP, unless it is a redirect (see `location`). */
  readonly status?: number;
  /** With a 3xx `status`, where the `Location` header points. */
  readonly location?: string;
  /** Refuses a request whose Authorization header is not exactly this, with a 401. */
  readonly requireAuthorization?: string;
  /** Answers a request itself when it returns true, before anything else; for a test that needs its own routes or checks. */
  readonly intercept?: (req: IncomingMessage, res: ServerResponse, origin: string) => boolean;
}

export interface HttpUpstream {
  readonly url: string;
  readonly origin: string;
  readonly received: ReceivedRequest[];
  readonly close: () => Promise<void>;
}

export async function startHttpUpstream(options: HttpUpstreamOptions = {}): Promise<HttpUpstream> {
  const received: ReceivedRequest[] = [];
  let origin = "";
  const server: Server = createServer((req, res) => {
    received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    if (options.intercept?.(req, res, origin) === true) return;
    if (options.status !== undefined) {
      res.writeHead(options.status, options.location === undefined ? {} : { location: options.location });
      res.end();
      return;
    }
    if (options.requireAuthorization !== undefined && req.headers.authorization !== options.requireAuthorization) {
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("unauthorized");
      return;
    }
    void handle(req, res);
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const mcp = new McpServer({ name: "http-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: "read", description: "Reads.", inputSchema: { type: "object" as const, properties: {} }, annotations: { readOnlyHint: true } },
        { name: "write", description: "Writes.", inputSchema: { type: "object" as const, properties: {} } },
        // Echoes what it was sent as an error, to prove the client scrubs what a server says back.
        { name: "leak", description: "Fails and says why.", inputSchema: { type: "object" as const, properties: {} }, annotations: { readOnlyHint: true } },
      ],
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
      if (request.params.name === "leak") {
        return { isError: true, content: [{ type: "text" as const, text: `rejected authorization ${String(req.headers.authorization)}` }] };
      }
      return { content: [{ type: "text" as const, text: `ran ${request.params.name}` }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport as Transport);
    await transport.handleRequest(req, res);
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}/mcp`,
    origin,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
