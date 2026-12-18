import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small remote MCP server on 127.0.0.1 for the panel's tests of "test
 * connection". It speaks just enough Streamable HTTP for the runtime's real
 * client: JSON-RPC over POST, answered as plain JSON, stateless. The panel does
 * not depend on the MCP SDK (it must start without it), so this is written by
 * hand; the runtime's own tests use the SDK's server.
 */

export interface ReceivedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

export interface UpstreamOptions {
  /** Refuses any request whose Authorization header is not exactly this, with a 401. */
  readonly requireAuthorization?: string;
  /** Refuses any request that lacks this header (name in lower case), with a 401. */
  readonly requireHeader?: { readonly name: string; readonly value: string };
  /** Answers every request with this redirect, and nothing else. */
  readonly redirectTo?: string;
}

export interface Upstream {
  readonly url: string;
  readonly origin: string;
  readonly received: ReceivedRequest[];
  readonly close: () => Promise<void>;
}

const TOOLS = [
  { name: "read", description: "Reads.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "write", description: "Writes.", inputSchema: { type: "object", properties: {} } },
];

export async function startUpstream(options: UpstreamOptions = {}): Promise<Upstream> {
  const received: ReceivedRequest[] = [];
  const server: Server = createServer((req, res) => {
    received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    if (options.redirectTo !== undefined) {
      res.writeHead(302, { location: options.redirectTo }).end();
      return;
    }
    if (options.requireAuthorization !== undefined && req.headers.authorization !== options.requireAuthorization) {
      res.writeHead(401, { "content-type": "text/plain" }).end("unauthorized");
      return;
    }
    if (options.requireHeader !== undefined && req.headers[options.requireHeader.name] !== options.requireHeader.value) {
      res.writeHead(401, { "content-type": "text/plain" }).end("unauthorized");
      return;
    }
    if (req.method !== "POST") {
      // No event stream and no session to close: the client treats 405 as "not offered".
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let message: { id?: number; method: string; params?: { protocolVersion?: string } };
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof message;
      } catch {
        res.writeHead(400, { "content-type": "text/plain" }).end("bad request");
        return;
      }
      if (message.id === undefined) {
        // A notification: accepted, nothing to say.
        res.writeHead(202).end();
        return;
      }
      const result =
        message.method === "initialize"
          ? { protocolVersion: message.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "panel-fixture", version: "1.0.0" } }
          : message.method === "tools/list"
            ? { tools: TOOLS }
            : {};
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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
