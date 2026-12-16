import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createLogger, type Adapter, type AdapterSession, type ApiTokenStore } from "@pontix/core";
import { resolveHttpMode, type HttpMode } from "./http-mode.js";
import { createRestHandler, isApiPath } from "./rest/index.js";
import type { ServeOptions, ThirdPartyConsent } from "./options.js";
import { startModules, type StartedModules } from "./server.js";

export interface HttpOptions extends ServeOptions {
  /** 127.0.0.1 by default. Anything else requires a token. */
  readonly host?: string;
  readonly port?: number;
  readonly token?: string;
  /**
   * Hostnames this hub will answer to, for DNS rebinding protection.
   *
   * A page in a browser on the same network can be made to resolve a hostname
   * it controls to this address and then talk to the hub as if it were the
   * page's own origin. Checking the Host header is what stops that, and it has
   * to be an allowlist because the attacker chooses the name.
   */
  readonly allowedHosts?: readonly string[];
  /**
   * The API tokens `/api/v1` accepts. Without it that API answers 401 to
   * everything: no token exists, and the MCP token is never accepted there.
   */
  readonly apiTokens?: ApiTokenStore;
  /** How long a REST call may wait for a module's request limit. For tests; 10 s by default. */
  readonly restMaxRateWaitMs?: number;
  /** The largest body a REST call may send, in bytes. For tests; 1 MiB by default. */
  readonly restMaxBodyBytes?: number;
}

/** Generous for a tool call's arguments; the responses are ours. */
const MAX_BODY_BYTES = 1024 * 1024;

export interface HttpHub {
  readonly server: Server;
  readonly listen: () => Promise<{ host: string; port: number }>;
  /** See `StartedModules.setEnabled`: applies to sessions already open and to new ones. */
  readonly setEnabled: (ids: readonly string[]) => Promise<void>;
  /** See `StartedModules.setThirdPartyConsent`. */
  readonly setThirdPartyConsent: (consent: ThirdPartyConsent) => Promise<void>;
  /** See `StartedModules.setPermissions`. */
  readonly setPermissions: StartedModules["setPermissions"];
  /** See `StartedModules.replaceModule`. */
  readonly replaceModule: StartedModules["replaceModule"];
  /** See `StartedModules.addModule`. */
  readonly addModule: StartedModules["addModule"];
  /** See `StartedModules.removeModule`. */
  readonly removeModule: StartedModules["removeModule"];
  /** See `StartedModules.setMcpServers`. */
  readonly setMcpServers: StartedModules["setMcpServers"];
  /** See `StartedModules.externalServers`. */
  readonly externalServers: StartedModules["externalServers"];
  /** See `StartedModules.catalogue`. */
  readonly catalogue: StartedModules["catalogue"];
  readonly close: () => Promise<void>;
}

/**
 * Serves the modules over HTTP, for clients that are not a local child process.
 *
 * Two transports on one hub, because the clients worth reaching disagree.
 * Streamable HTTP at `/mcp` is the current spec and what Alexa+ asks for;
 * Server-Sent Events at `/sse` is what Home Assistant's MCP integration speaks.
 * Supporting one would mean choosing which of them to not work with.
 *
 * The modules start **once**. Each connected client gets its own `McpServer` —
 * a server binds a single transport — but they share the sessions, the
 * limiters and the caches, so a second client costs a map entry rather than
 * another round of logins against somebody's supermarket.
 */
export async function serveHttp(
  adapters: readonly Adapter<AdapterSession>[],
  options: HttpOptions = {},
): Promise<HttpHub> {
  const mode = resolveHttpMode({
    host: options.host ?? "127.0.0.1",
    port: options.port ?? 7800,
    token: options.token,
  });

  // Long-lived: a module switched on before its credentials are in stays
  // reported as unavailable and is retried, rather than stopping the hub.
  const started = await startModules(adapters, options);

  // One map per transport, keyed by the session id each reports. Separate
  // rather than a union: the two have different methods, and narrowing a union
  // on every request would be checking something the route already knows.
  const streams = new Map<string, Held<StreamableHTTPServerTransport>>();
  const events = new Map<string, Held<SSEServerTransport>>();

  /**
   * Host and origin checking, resolved when a transport is created rather than
   * up front.
   *
   * Up front is wrong twice: with port 0 the operating system has not assigned
   * a port yet, and behind a proxy or a tunnel the Host a client sends is the
   * external name, which never matches the address being bound. So the default
   * is read from what is actually listening, and `allowedHosts` is how you
   * declare the name a tunnel presents.
   */
  const hosts = (): string[] => {
    if (options.allowedHosts !== undefined) return [...options.allowedHosts];
    const address = httpServer.address();
    const port = typeof address === "object" && address !== null ? address.port : mode.port;
    return [`${mode.host}:${port}`, `localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  };
  const dns = (): { enableDnsRebindingProtection: true; allowedHosts: string[] } => ({
    enableDnsRebindingProtection: true,
    allowedHosts: hosts(),
  });

  // The REST API checks the same list on its own: the SDK's check covers only
  // the transports it builds.
  const rest = createRestHandler({
    tokens: options.apiTokens,
    catalogue: started.catalogue,
    allowedHosts: hosts,
    version: options.version ?? "0.0.0",
    files: () => options.files?.serving?.(),
    logger: createLogger(options.logLevel ?? "info", "pontix"),
    ...(options.restMaxRateWaitMs === undefined ? {} : { maxRateWaitMs: options.restMaxRateWaitMs }),
    ...(options.restMaxBodyBytes === undefined ? {} : { maxBodyBytes: options.restMaxBodyBytes }),
  });

  const httpServer = createServer((request, response) => {
    void route(request, response).catch(() => {
      // Never let an unexpected failure describe itself to the network.
      if (!response.headersSent) response.writeHead(500, JSON_TYPE);
      response.end('{"error":"internal_error"}');
    });
  });

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://hub.invalid");

    // Unauthenticated on purpose: a tunnel or a container needs to know the hub
    // is alive without holding a credential, and it reveals nothing.
    if (url.pathname === "/health") {
      response.writeHead(200, JSON_TYPE);
      response.end(JSON.stringify({ ok: true, modules: started.modules().length }));
      return;
    }

    // Before the MCP token is looked at, and for loopback with no token too: the
    // REST API has its own credential and never accepts the MCP one.
    if (isApiPath(url.pathname)) {
      await rest(request, response, url);
      return;
    }

    if (!authorized(request, mode)) {
      // No hint about which half was wrong, and no `WWW-Authenticate` naming a
      // scheme to try: this endpoint is not a login form.
      response.writeHead(401, JSON_TYPE);
      response.end('{"error":"unauthorized"}');
      return;
    }

    if (url.pathname === "/mcp") {
      await streamable(request, response);
      return;
    }
    if (url.pathname === "/sse" && request.method === "GET") {
      await openSse(response);
      return;
    }
    if (url.pathname === "/messages" && request.method === "POST") {
      await postSse(request, response, url);
      return;
    }

    response.writeHead(404, JSON_TYPE);
    response.end('{"error":"not_found"}');
  }

  /** The current spec: one endpoint, sessions carried in a header. */
  async function streamable(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const existing = request.headers["mcp-session-id"];
    const id = typeof existing === "string" ? existing : undefined;
    const known = id === undefined ? undefined : streams.get(id);

    if (known !== undefined) {
      await known.transport.handleRequest(request, response, await body(request));
      return;
    }

    if (id !== undefined) {
      // A session we do not have. Saying so beats silently opening a new one,
      // which would look like a working reconnect and lose the client's state.
      response.writeHead(404, JSON_TYPE);
      response.end('{"error":"unknown_session"}');
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessionclosed: (closed) => {
        streams.delete(closed);
      },
      ...dns(),
    });
    const server = started.build();
    await connect(server, transport);
    // Chained, not replaced: connecting installed a handler that tells the
    // server it is gone, and that is how it stops being offered tool changes.
    const connected = transport.onclose;
    transport.onclose = () => {
      connected?.();
      if (transport.sessionId !== undefined) streams.delete(transport.sessionId);
    };

    await transport.handleRequest(request, response, await body(request));
    if (transport.sessionId !== undefined) streams.set(transport.sessionId, { transport, server });
    // A first request that never opened a session (a malformed initialize)
    // leaves a server nobody can reach; closing it lets the runtime forget it.
    else await server.close().catch(() => undefined);
  }

  /** The older transport, and the one Home Assistant's integration speaks. */
  async function openSse(response: ServerResponse): Promise<void> {
    const transport = new SSEServerTransport("/messages", response, dns());
    const server = started.build();
    await connect(server, transport);
    events.set(transport.sessionId, { transport, server });
    const connected = transport.onclose;
    transport.onclose = () => {
      connected?.();
      events.delete(transport.sessionId);
    };
  }

  async function postSse(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    const id = url.searchParams.get("sessionId") ?? "";
    const known = events.get(id);
    if (known === undefined) {
      response.writeHead(404, JSON_TYPE);
      response.end('{"error":"unknown_session"}');
      return;
    }
    await known.transport.handlePostMessage(request, response, await body(request));
  }

  return {
    server: httpServer,
    setEnabled: started.setEnabled,
    setThirdPartyConsent: started.setThirdPartyConsent,
    setPermissions: started.setPermissions,
    replaceModule: started.replaceModule,
    addModule: started.addModule,
    removeModule: started.removeModule,
    setMcpServers: started.setMcpServers,
    externalServers: started.externalServers,
    catalogue: started.catalogue,
    listen: () =>
      new Promise((ready) => {
        httpServer.listen(mode.port, mode.host, () => {
          const address = httpServer.address();
          ready(
            typeof address === "object" && address !== null
              ? { host: address.address, port: address.port }
              : { host: mode.host, port: mode.port },
          );
        });
      }),
    close: async () => {
      // Sessions first: a stream still open holds the socket, and closing the
      // listener while one is attached leaves the process alive with a module
      // session and its credentials resident.
      for (const held of [...streams.values(), ...events.values()]) {
        await held.transport.close().catch(() => undefined);
      }
      streams.clear();
      events.clear();
      await new Promise<void>((done) => httpServer.close(() => done()));
      await started.close();
    },
  };
}

interface Held<T> {
  readonly transport: T;
  readonly server: McpServer;
}

/**
 * Connects a server to a transport.
 *
 * The cast is deliberate and narrow. `StreamableHTTPServerTransport` exposes
 * `onclose` as a setter typed `(() => void) | undefined`, while the SDK's own
 * `Transport` interface declares `onclose?: () => void` — which under
 * `exactOptionalPropertyTypes` are different types. Both are the SDK's, both
 * describe the same object, and it satisfies the interface at runtime. The
 * strictness stays on: it has caught real defects in this repository, and one
 * explained cast is a better price than turning it off.
 */
async function connect(server: McpServer, transport: StreamableHTTPServerTransport | SSEServerTransport): Promise<void> {
  await server.connect(transport as Parameters<McpServer["connect"]>[0]);
}

const JSON_TYPE = { "content-type": "application/json; charset=utf-8" } as const;

/**
 * Constant-time bearer check.
 *
 * Loopback with no token is allowed — see http-mode.ts for why that is the one
 * exception and not a convenience.
 */
function authorized(request: IncomingMessage, mode: HttpMode): boolean {
  if (mode.token === undefined) return true;

  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;

  const offered = Buffer.from(header.slice("Bearer ".length).trim());
  const expected = Buffer.from(mode.token);
  return offered.length === expected.length && timingSafeEqual(offered, expected);
}


/** Bounded, because an endpoint on a network must not be a memory sink. */
async function body(request: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) {
      request.destroy();
      return undefined;
    }
  }
  if (raw === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
