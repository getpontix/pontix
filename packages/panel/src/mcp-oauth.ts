import {
  MCP_OAUTH_CLIENT,
  MCP_OAUTH_CLIENT_SECRET,
  MCP_OAUTH_TOKENS,
  mcpSecretModule,
  type McpHttpServerConfig,
  type McpServerConfig,
  type PendingAuthorizations,
  type SecretStore,
} from "@pontix/core";
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { plainErrorCode } from "./oauth.js";

/**
 * The panel's half of signing in to a remote MCP server with OAuth (#202).
 *
 * `startMcpSignIn` finds out how the server signs people in, gets a client for
 * Pontix and hands back the address to open. `finishMcpSignIn` runs when the
 * browser comes back to the panel's existing `/oauth/callback`: it trades the
 * code for tokens and writes them to the store. The panel writes the tokens only
 * here; from then on `pontix serve` is their one writer (it refreshes them, and
 * some servers revoke the grant when two writers replay a rotated refresh token).
 *
 * Nothing the provider sends or returns (code, state, tokens, client secret) is
 * written to a log, a response or a page. The pages and errors here are fixed
 * texts.
 */

/** A start or finish that cannot go on, with a status and a code the page can act on. Its message is always safe to show. */
export class McpSignInError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "McpSignInError";
  }
}

/** What a pending sign-in carries from the start to the callback. `kind` tells it from a connector's. */
export interface McpPendingSignIn {
  readonly kind: "mcp";
  /** The server's url and client id when it started: a sign-in for a server edited since is not saved. */
  readonly url: string;
  readonly configuredClientId: string | undefined;
  codeVerifier: string;
  readonly authorizationServerUrl: string;
  readonly metadata: AuthorizationServerMetadata;
  readonly client: OAuthClientInformationMixed;
  /** True when this sign-in registered the client: only then is it stored. */
  readonly registered: boolean;
  readonly resource: string;
  readonly redirectUri: string;
}

export function isMcpPending(context: unknown): context is McpPendingSignIn {
  return typeof context === "object" && context !== null && (context as { kind?: unknown }).kind === "mcp";
}

export interface SignInDeps {
  readonly pending: PendingAuthorizations;
  /** Where the provider sends the browser back to. */
  readonly redirectUri: string;
  readonly secrets: SecretStore | undefined;
}

/** Long enough for a slow authorization server, short enough that a stuck one does not hold the button. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * `fetch` for the authorization server: never follows a redirect (a 3xx from a
 * metadata, registration or token endpoint is refused, not chased) and gives up
 * after a deadline. The configured headers are never given to it.
 */
export function refuseRedirects(fetchImpl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init, redirect: "manual" });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("redirect refused");
    }
    return response;
  };
}

const isLoopback = (hostname: string): boolean => hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);

/** An endpoint the authorization server named must be https (http only to loopback): a token or a code must not cross the network in the clear. */
function checkEndpoint(value: string | undefined): void {
  if (value === undefined) return;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw discoveryFailed();
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) throw discoveryFailed();
}

const discoveryFailed = (): McpSignInError =>
  new McpSignInError(502, "oauth_discovery_failed", "Could not read how this server signs people in. Check its address, then try again.");

const clientNeeded = (): McpSignInError =>
  new McpSignInError(
    409,
    "oauth_client_needed",
    "This server does not register clients by itself. Enter a client id (and secret, if it has one) for Pontix and try again.",
  );

/** What `oauth_client` holds: the registered client, and where it was registered, so it is reused only for the same issuer and redirect. */
interface StoredClient {
  readonly client_id: string;
  readonly client_secret?: string;
  readonly issuer: string;
  readonly redirect_uris: readonly string[];
}

function parseStoredClient(raw: string | undefined): StoredClient | undefined {
  if (raw === undefined) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (typeof value["client_id"] !== "string" || value["client_id"] === "" || typeof value["issuer"] !== "string") return undefined;
    return {
      client_id: value["client_id"],
      ...(typeof value["client_secret"] === "string" ? { client_secret: value["client_secret"] } : {}),
      issuer: value["issuer"],
      redirect_uris: Array.isArray(value["redirect_uris"]) ? value["redirect_uris"].filter((uri): uri is string => typeof uri === "string") : [],
    };
  } catch {
    return undefined;
  }
}

/** Finds out how to sign in, makes sure Pontix has a client there, and returns the address the owner opens. */
export async function startMcpSignIn(
  config: McpHttpServerConfig,
  serverId: string,
  deps: SignInDeps,
  fetchImpl: typeof fetch = fetch,
): Promise<{ authorizationUrl: string }> {
  const oauth = config.oauth;
  if (oauth === undefined) throw new McpSignInError(400, "not_oauth", "This server does not sign in with OAuth.");
  // Tokens and a registered client have nowhere to go without the store.
  if (deps.secrets === undefined) {
    throw new McpSignInError(501, "no_credential_store", "This panel has nowhere to keep a sign-in; set PONTIX_SECRET_KEY.");
  }
  const secrets = deps.secrets;
  const module = mcpSecretModule(serverId);
  const fetchFn = refuseRedirects(fetchImpl);
  // Loaded when first used: the panel starts without the MCP SDK.
  const sdk = await import("@modelcontextprotocol/sdk/client/auth.js");
  const { checkResourceAllowed } = await import("@modelcontextprotocol/sdk/shared/auth-utils.js");

  let info: Awaited<ReturnType<typeof sdk.discoverOAuthServerInfo>>;
  try {
    info = await sdk.discoverOAuthServerInfo(config.url, { fetchFn });
  } catch {
    throw discoveryFailed();
  }
  const metadata = info.authorizationServerMetadata;
  if (metadata === undefined) throw discoveryFailed();
  checkEndpoint(metadata.authorization_endpoint);
  checkEndpoint(metadata.token_endpoint);
  checkEndpoint(metadata.registration_endpoint);

  // RFC 8707: the token is asked for the resource the metadata declares, as it states it, when the server's url falls under it
  // (same origin, path prefix: Notion declares its origin and serves /mcp). With no metadata, the url itself.
  const declared = info.resourceMetadata?.resource;
  if (declared !== undefined && !checkResourceAllowed({ requestedResource: config.url, configuredResource: declared })) throw discoveryFailed();
  const resource = declared ?? config.url;

  let client: OAuthClientInformationMixed;
  let registered = false;
  if (oauth.clientId !== undefined) {
    const secret = secrets.get(module, MCP_OAUTH_CLIENT_SECRET);
    client = { client_id: oauth.clientId, ...(secret === undefined || secret === "" ? {} : { client_secret: secret }) };
  } else {
    const stored = parseStoredClient(secrets.get(module, MCP_OAUTH_CLIENT));
    if (stored !== undefined && stored.issuer === metadata.issuer && stored.redirect_uris.includes(deps.redirectUri)) {
      client = stored as OAuthClientInformationMixed;
    } else {
      if (metadata.registration_endpoint === undefined) throw clientNeeded();
      try {
        client = await sdk.registerClient(info.authorizationServerUrl, {
          metadata,
          clientMetadata: {
            redirect_uris: [deps.redirectUri],
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            client_name: "Pontix",
            ...(oauth.scope === undefined ? {} : { scope: oauth.scope }),
          },
          fetchFn,
        });
      } catch {
        throw clientNeeded();
      }
      registered = true;
    }
  }

  // The state is minted first because the verifier the SDK makes goes in what it guards.
  const pending: McpPendingSignIn = {
    kind: "mcp",
    url: config.url,
    configuredClientId: oauth.clientId,
    codeVerifier: "",
    authorizationServerUrl: info.authorizationServerUrl,
    metadata,
    client,
    registered,
    resource,
    redirectUri: deps.redirectUri,
  };
  const { state } = deps.pending.begin(serverId, undefined, pending);
  try {
    const started = await sdk.startAuthorization(info.authorizationServerUrl, {
      metadata,
      clientInformation: client,
      redirectUrl: deps.redirectUri,
      state,
      resource,
      ...(oauth.scope === undefined ? {} : { scope: oauth.scope }),
    });
    pending.codeVerifier = started.codeVerifier;
    return { authorizationUrl: started.authorizationUrl.toString() };
  } catch {
    deps.pending.redeem(state);
    throw discoveryFailed();
  }
}

export interface FinishDeps {
  readonly secrets: SecretStore | undefined;
  /** The server as `panel.json` holds it now; asked again after the exchange, which can take a while. */
  readonly server: () => McpServerConfig | undefined;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface ResultPage {
  readonly status: number;
  readonly title: string;
  readonly message: string;
}

const NOT_COMPLETED = "Sign-in was not completed";

/** The browser is back: checks it, trades the code for tokens and stores them. Always answers with a page; never throws. */
export async function finishMcpSignIn(
  serverId: string,
  pending: McpPendingSignIn,
  params: URLSearchParams,
  deps: FinishDeps,
): Promise<ResultPage> {
  const page = (status: number, title: string, message: string): ResultPage => ({ status, title, message });
  // RFC 9207: a response that names its issuer must name the one this sign-in started with.
  const issuer = params.get("iss");
  const expected = pending.metadata.issuer;
  const issuerRequired = (pending.metadata as { authorization_response_iss_parameter_supported?: boolean }).authorization_response_iss_parameter_supported === true;
  if ((issuer !== null && issuer !== expected) || (issuer === null && issuerRequired)) {
    return page(400, NOT_COMPLETED, "The answer did not come from the server this sign-in was started with. Nothing was saved. Start again from the panel.");
  }
  const refused = params.get("error");
  if (refused !== null) {
    const code = plainErrorCode(refused);
    return page(400, NOT_COMPLETED, `The server reported an error${code === undefined ? "" : `: ${code}`}. Nothing was saved. Start again from the panel.`);
  }
  const code = params.get("code");
  if (code === null || code === "") return page(400, NOT_COMPLETED, "The server sent no authorization code. Nothing was saved.");
  if (deps.secrets === undefined) return page(501, "Sign-in cannot be saved", "This panel has no credential store to save it in.");
  const secrets = deps.secrets;

  const changed = page(409, "Sign-in cannot be saved", "The server was changed or removed while you were signing in. Nothing was saved. Start again from the panel.");
  const unchanged = (): boolean => {
    const server = deps.server();
    return server?.transport === "http" && server.oauth !== undefined && server.url === pending.url && server.oauth.clientId === pending.configuredClientId;
  };
  if (!unchanged()) return changed;

  let tokens: OAuthTokens;
  try {
    const sdk = await import("@modelcontextprotocol/sdk/client/auth.js");
    tokens = await sdk.exchangeAuthorization(pending.authorizationServerUrl, {
      metadata: pending.metadata,
      clientInformation: pending.client,
      authorizationCode: code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri,
      resource: pending.resource,
      fetchFn: refuseRedirects(deps.fetch),
    });
  } catch {
    // Nothing of the error is said: its text can quote what the server sent.
    return page(502, NOT_COMPLETED, "The server refused the code or could not be reached. Nothing was saved. Start again from the panel.");
  }
  const stored = {
    access_token: tokens.access_token,
    token_type: tokens.token_type,
    ...(tokens.refresh_token === undefined ? {} : { refresh_token: tokens.refresh_token }),
    ...(tokens.expires_in === undefined ? {} : { expires_in: tokens.expires_in }),
    ...(tokens.scope === undefined ? {} : { scope: tokens.scope }),
    issuer: expected,
    obtained_at: (deps.now ?? Date.now)(),
  };
  const client = pending.client as { client_id: string; client_secret?: string };
  // The exchange awaited: the server may have been removed or edited meanwhile, and these tokens
  // must not outlive it. Nothing awaits between this check and the write.
  if (!unchanged()) return changed;
  try {
    // One write, so the runtime never sees tokens without the client they belong to.
    secrets.update(mcpSecretModule(serverId), undefined, () => ({
      set: {
        [MCP_OAUTH_TOKENS]: JSON.stringify(stored),
        ...(pending.registered
          ? {
              [MCP_OAUTH_CLIENT]: JSON.stringify({
                client_id: client.client_id,
                ...(client.client_secret === undefined ? {} : { client_secret: client.client_secret }),
                issuer: expected,
                redirect_uris: [pending.redirectUri],
              }),
            }
          : {}),
      },
      forget: [],
    }));
  } catch {
    return page(500, "Sign-in cannot be saved", "The credential store could not be written. Nothing was saved. Fix the store and start again from the panel.");
  }
  return page(200, `${serverId} is signed in`, "The sign-in is saved. You can close this tab and return to the panel.");
}
