import { PontixError, mcpSecretKey, type Logger, type McpHttpServerConfig } from "@pontix/core";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpLaunchError } from "./stdio.js";
import { StoredOAuthProvider, type McpOAuthStore } from "./oauth.js";
import { StdioSupervisor, type PreparedLaunch, type StdioSupervisorOptions } from "./supervisor.js";

/**
 * How a remote MCP server (Streamable HTTP, issue #201) is reached.
 *
 * The owner's headers are the only credential: each is a literal, or a secret
 * read from the store when the attempt starts, so a rotated token is used by
 * the next connection. A secret never appears in a message here, only the name
 * of the header and the key it came from, and both its raw and its prefixed
 * form go to the client's scrubber.
 *
 * Redirects are never followed. A header that was sent to the configured origin
 * must not be re-sent to wherever that origin points, and the SDK offers no
 * switch that covers its event-stream request, so every request goes through a
 * `fetch` that asks for `redirect: "manual"` and treats any 3xx as a failure.
 * Nothing is ever sent to the `Location`.
 */

/** Reads one `SecretStore` key; `undefined` when it is not set. */
export type ResolveSecret = (key: string) => string | undefined | Promise<string | undefined>;

export interface HttpConnection {
  /** A fresh transport per call: a failed client stays closed, as with stdio. */
  readonly makeTransport: () => Transport;
  /** Every secret value that is sent, raw and prefixed, for scrubbing what the server says back. */
  readonly secrets: readonly string[];
}

/** The origin of where a redirect points, and nothing else of it: a path or query could carry a token. */
function redirectTarget(location: string | null, requestUrl: string): string {
  if (location === null) return "another location";
  try {
    return new URL(location, requestUrl).origin;
  } catch {
    return "another location";
  }
}

/**
 * `fetch` that never follows a redirect. Node answers `redirect: "manual"` with
 * the 3xx itself (a browser would give an opaque response); both are refused.
 */
export function noRedirectFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, { ...init, redirect: "manual" });
    const redirected = response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400);
    if (!redirected) return response;
    await response.body?.cancel().catch(() => undefined);
    const requestUrl = input instanceof Request ? input.url : String(input);
    throw new PontixError(
      "upstream_changed",
      `The server redirected to ${redirectTarget(response.headers.get("location"), requestUrl)}. Pontix does not follow redirects for remote servers; set the url to where the server really is.`,
    );
  };
}

export interface HttpConnectionOptions {
  /** Injected so tests can watch what is sent. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /**
   * Where a server that signs in with OAuth keeps its tokens, and the only
   * thing the runtime may write there. Without one the stored tokens are read
   * and never refreshed, which is what a one-off check from the panel wants.
   */
  readonly oauthStore?: McpOAuthStore;
}

/** Resolves the headers and returns how to connect. Throws `McpLaunchError`, which is not retried, when a header cannot be built. */
export async function prepareHttpConnection(
  serverId: string,
  config: Pick<McpHttpServerConfig, "url" | "headers" | "oauth">,
  resolveSecret: ResolveSecret,
  options: HttpConnectionOptions = {},
): Promise<HttpConnection> {
  const headers: Record<string, string> = {};
  const secrets = new Set<string>();
  for (const [name, source] of Object.entries(config.headers)) {
    let value: string;
    if ("secret" in source) {
      const secret = await resolveSecret(source.secret);
      // An empty header would look configured and fail as a 401 somewhere harder to read.
      if (secret === undefined || secret === "") {
        throw new McpLaunchError("missing_secret", `The secret "${source.secret}" for the ${name} header is not set.`);
      }
      value = `${source.prefix ?? ""}${secret}`;
      secrets.add(secret);
      secrets.add(value);
    } else {
      value = source.value;
    }
    try {
      new Headers({ [name]: value });
    } catch {
      // The platform's own message can quote the value, so it is not passed on.
      throw new McpLaunchError("invalid_header", `The value of the ${name} header is not allowed in an HTTP header (control characters or line breaks).`);
    }
    headers[name] = value;
  }
  const url = new URL(config.url);
  const fetchImpl = noRedirectFetch(options.fetch);
  if (config.oauth !== undefined) {
    const store = options.oauthStore ?? {
      read: (name: string) => resolveSecret(mcpSecretKey(serverId, name)),
    };
    // Live: a refresh adds the new tokens, so what a server echoes back is still scrubbed.
    const live = [...secrets];
    const provider = new StoredOAuthProvider({ serverId, url, config: config.oauth, headers, store, baseFetch: fetchImpl, secrets: live });
    // Nothing to present means no request: the owner has to sign in first.
    await provider.preflight();
    return { makeTransport: () => provider.makeTransport(), secrets: live };
  }
  return {
    // The SDK's class declares `sessionId: string | undefined` where `Transport` has an optional one.
    makeTransport: () => new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: fetchImpl }) as Transport,
    secrets: [...secrets],
  };
}

export interface HttpServerDeps {
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly resolveSecret: ResolveSecret;
  readonly connection?: HttpConnectionOptions;
  /** The one place this server's OAuth tokens may be written (see `McpOAuthStore`). */
  readonly oauthStore?: McpOAuthStore;
  readonly supervisor?: Partial<Pick<StdioSupervisorOptions, "client" | "timers" | "now" | "createClient" | "initialBackoffMs" | "maxBackoffMs">>;
}

/** Wires one remote `mcpServers` entry to the same supervisor stdio servers use. There is nothing to install. */
export function createHttpSupervisor(serverId: string, config: McpHttpServerConfig, deps: HttpServerDeps): StdioSupervisor {
  return new StdioSupervisor({
    serverId,
    logger: deps.logger,
    ...deps.supervisor,
    prepare: (): Promise<PreparedLaunch> => prepareHttpConnection(serverId, config, deps.resolveSecret, {
        ...deps.connection,
        ...(deps.oauthStore === undefined ? {} : { oauthStore: deps.oauthStore }),
      }),
  });
}
