import { AsyncLocalStorage } from "node:async_hooks";
import {
  MCP_OAUTH_CLIENT,
  MCP_OAUTH_CLIENT_SECRET,
  MCP_OAUTH_TOKENS,
  PontixError,
  type McpOAuthConfig,
} from "@pontix/core";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { McpLaunchError } from "./launch-error.js";

/**
 * Signing in to a remote MCP server with OAuth (issue #202).
 *
 * The owner signs in from the panel, which stores the tokens and the client in
 * the encrypted store. This file is the runtime's half: it connects with the
 * stored access token, and refreshes it when the server stops accepting it.
 * It never opens a browser, never registers a client and never asks anybody to
 * sign in; when only a person can fix something it says `sign_in_required`.
 *
 * Why only the runtime refreshes: some authorization servers (Notion's) rotate
 * the refresh token on every use and revoke the whole grant when an old one is
 * replayed. Two processes that refreshed would sooner or later replay. The
 * panel writes the tokens once, at sign-in; from then on `pontix serve` is the
 * only writer, and within it a per-server gate lets one request refresh at a
 * time.
 */

/**
 * What the provider may touch in the store, for one server: it reads the
 * `oauth_*` secrets and writes only `oauth_tokens`. A store without the two
 * write methods is read-only, and then nothing is ever refreshed (see
 * `StoredOAuthProvider.tokens`).
 */
export interface McpOAuthStore {
  /** One of the `oauth_*` secret names of this server. */
  read(name: string): string | undefined | Promise<string | undefined>;
  /** Replaces `oauth_tokens` with what `decide` returns, deciding from what is stored at that moment. */
  updateTokens?(decide: (current: string | undefined) => string): void;
  /** Names this server's store in this process (its file and module), for state that must outlive one view of it. */
  readonly pendingKey?: string;
  /** Forgets `oauth_tokens` only while it still holds `expected`: a sign-in saved meanwhile is not erased. */
  forgetTokens?(expected: string | undefined): void;
}

/**
 * The SDK reads a redirect URL even to refresh, and takes a provider without
 * one for a machine-to-machine flow (client credentials), which this is not.
 * Nothing is ever sent to it: `redirectToAuthorization` refuses.
 */
const NEVER_USED_REDIRECT = "http://localhost/oauth/callback";

const SIGN_IN_MESSAGE = "Sign-in required: sign in to this server from the Pontix panel.";

function signInRequired(): McpLaunchError {
  return new McpLaunchError("sign_in_required", SIGN_IN_MESSAGE);
}

type StoredTokens = OAuthTokens & { obtained_at?: number };

/**
 * Refreshed tokens that could not be written, with the stored value they replace, for the whole
 * process and keyed by server (`McpOAuthStore.pendingKey`, else `mcp.<id>`): a supervisor rebuilt
 * on a config change, or any other view of the same store, must find them too. See `saveTokens`.
 */
const unsaved = new Map<string, { basedOn: string | undefined; tokens: StoredTokens }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The stored tokens, or `undefined` when there are none or the value is not tokens: a malformed value counts as no sign-in. */
export function parseStoredTokens(raw: string | undefined): StoredTokens | undefined {
  const value = parseJson(raw);
  if (value === undefined) return undefined;
  const { access_token, token_type, refresh_token, expires_in, scope, issuer, obtained_at } = value;
  if (typeof access_token !== "string" || access_token === "" || typeof token_type !== "string") return undefined;
  return {
    access_token,
    token_type,
    ...(typeof refresh_token === "string" && refresh_token !== "" ? { refresh_token } : {}),
    ...(typeof expires_in === "number" ? { expires_in } : {}),
    ...(typeof scope === "string" ? { scope } : {}),
    ...(typeof issuer === "string" ? { issuer } : {}),
    ...(typeof obtained_at === "number" ? { obtained_at } : {}),
  };
}

function parseStoredClient(raw: string | undefined): OAuthClientInformationMixed | undefined {
  const value = parseJson(raw);
  if (value === undefined || typeof value["client_id"] !== "string" || value["client_id"] === "") return undefined;
  return value as unknown as OAuthClientInformationMixed;
}

/** Lets one holder in at a time, in order. */
class Gate {
  private tail: Promise<void> = Promise.resolve();
  acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    return previous.then(() => release);
  }
}

/** One `send` of the transport, and the gate it may be holding while it recovers from a 401. */
interface SendContext {
  release?: () => void;
  done: boolean;
  /** The request this one was started from, when it was: the gate it holds is held for this one too. */
  parent?: SendContext;
}

/** Whether this request, or the one it was started from, holds the gate now. One that has finished released it. */
export function holdsGate(context: SendContext | undefined): boolean {
  for (let c = context; c !== undefined; c = c.parent) if (c.release !== undefined && !c.done) return true;
  return false;
}

export interface OAuthConnectionInput {
  readonly serverId: string;
  readonly url: URL;
  readonly config: McpOAuthConfig | undefined;
  /** The owner's configured headers, already resolved. Sent to the server's own origin only. */
  readonly headers: Readonly<Record<string, string>>;
  readonly store: McpOAuthStore;
  /** The fetch that refuses every redirect. */
  readonly baseFetch: typeof fetch;
  /** Filled with every token and client secret in use, for the client's scrubber. Kept live: a refresh adds to it. */
  readonly secrets: string[];
  readonly now?: () => number;
}

/**
 * The SDK's provider, backed by the store, for one connection attempt.
 *
 * Everything the SDK may call that would involve a person is refused with
 * `sign_in_required`: there is no way to start an authorization from here.
 */
export class StoredOAuthProvider implements OAuthClientProvider {
  private readonly gate = new Gate();
  private readonly sends = new AsyncLocalStorage<SendContext>();
  /** Why a refresh did not happen when the reason was the network or the authorization server, not a refusal. */
  private refreshFailure: Error | undefined;
  private readonly now: () => number;
  private readonly pendingKey: string;
  /** The raw `oauth_tokens` this connection last read at the start or wrote itself: what its terminal failures may forget. */
  private knownRaw: string | undefined;

  constructor(private readonly input: OAuthConnectionInput) {
    this.now = input.now ?? Date.now;
    this.pendingKey = input.store.pendingKey ?? `mcp.${input.serverId}`;
  }

  get redirectUrl(): string {
    return NEVER_USED_REDIRECT;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      redirect_uris: [NEVER_USED_REDIRECT],
      client_name: "Pontix",
      ...(this.input.config?.scope === undefined ? {} : { scope: this.input.config.scope }),
    };
  }

  /** There is no `saveClientInformation`: without it the SDK cannot register a client, and says so before any request. */

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const clientId = this.input.config?.clientId;
    if (clientId !== undefined) {
      const secret = await this.input.store.read(MCP_OAUTH_CLIENT_SECRET);
      if (secret !== undefined && secret !== "") this.remember(secret);
      return { client_id: clientId, ...(secret === undefined || secret === "" ? {} : { client_secret: secret }) };
    }
    const client = parseStoredClient(await this.input.store.read(MCP_OAUTH_CLIENT));
    if (typeof client?.client_secret === "string") this.remember(client.client_secret);
    return client;
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const raw = await this.input.store.read(MCP_OAUTH_TOKENS);
    let stored = parseStoredTokens(raw);
    // Whatever is stored now is what this connection uses from here on, so it is what a terminal failure forgets.
    this.knownRaw = raw;
    const pending = unsaved.get(this.pendingKey);
    if (pending !== undefined) {
      // A refresh whose result could not be written: the stored refresh token is spent, so
      // the newest tokens in memory are the ones to use, until something else is stored.
      if (raw === pending.basedOn) stored = pending.tokens;
      else unsaved.delete(this.pendingKey);
    }
    if (stored === undefined) return undefined;
    this.remember(stored.access_token, stored.refresh_token);
    // Without a way to save what a refresh returns, a refresh would spend the
    // refresh token and lose its successor. Such a reader gets the access token only.
    if (this.input.store.updateTokens === undefined && stored.refresh_token !== undefined) {
      const { refresh_token: _refresh, ...readOnly } = stored;
      return readOnly;
    }
    return stored;
  }

  saveTokens(tokens: OAuthTokens): void {
    const { updateTokens } = this.input.store;
    if (updateTokens === undefined) throw new Error("The credential store cannot be written, so the refreshed sign-in cannot be kept.");
    this.remember(tokens.access_token, tokens.refresh_token);
    let before: string | undefined;
    let written: StoredTokens | undefined;
    let json = "";
    try {
      updateTokens.call(this.input.store, (current) => {
        before = current;
        const previous = parseStoredTokens(current);
        // A refresh response may leave the refresh token out, meaning "keep using yours".
        const refresh = tokens.refresh_token ?? previous?.refresh_token;
        const next = { ...tokens, ...(refresh === undefined ? {} : { refresh_token: refresh }), obtained_at: this.now() };
        written = parseStoredTokens(JSON.stringify(next));
        json = JSON.stringify(next);
        return json;
      });
    } catch {
      // The service has already rotated the refresh token, so the one in the store is
      // spent and replaying it would revoke the grant. Keep the newest tokens in memory
      // (for this process, across attempts) and end this attempt for good: a backoff
      // retry would be a replay hazard if memory were lost, and it would not fix a store
      // that cannot be written. The next attempt, once the secrets file changes, resumes
      // from the memory copy and tries to save it again.
      const kept = written ?? parseStoredTokens(JSON.stringify({ ...tokens, obtained_at: this.now() }));
      if (kept !== undefined) unsaved.set(this.pendingKey, { basedOn: before ?? this.knownRaw, tokens: kept });
      const failure = new McpLaunchError("store_unwritable", "The refreshed sign-in could not be saved to the credential store. Pontix keeps it in memory; fix the store and it is saved again.");
      // The SDK calls this inside the refresh it swallows errors from; the next hook it reaches says why.
      this.refreshFailure = failure;
      throw failure;
    }
    unsaved.delete(this.pendingKey);
    this.knownRaw = json;
  }

  /** Never the client: what the owner registered or typed in stays, so Reconnect needs no new registration. */
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all" || scope === "tokens") this.forgetTokens();
  }

  /**
   * Called at the start of every `auth()`. It reads nothing from the store
   * (discovery runs again each time, which is a few requests an hour) and is
   * where the note of an earlier refresh failure is dropped.
   */
  discoveryState(): undefined {
    this.refreshFailure = undefined;
    return undefined;
  }

  /**
   * The SDK reaches this when it has no tokens, or when a refresh failed for a
   * reason that is not a rejection (it swallows those and starts a sign-in
   * instead). A network or server failure is reported as such, with the tokens
   * kept, so it is retried; only a person can fix anything else.
   */
  redirectToAuthorization(): never {
    throw this.refreshFailure ?? signInRequired();
  }

  saveCodeVerifier(): never {
    throw this.refreshFailure ?? signInRequired();
  }

  codeVerifier(): never {
    throw signInRequired();
  }

  /** Only the tokens this connection used: a sign-in the panel saved since is somebody else's. */
  forgetTokens(): void {
    unsaved.delete(this.pendingKey);
    this.input.store.forgetTokens?.(this.knownRaw);
  }

  /** Checked before connecting: with nothing to present, no request is made at all. */
  async preflight(): Promise<void> {
    this.knownRaw = await this.input.store.read(MCP_OAUTH_TOKENS);
    if ((await this.tokens()) === undefined || (await this.clientInformation()) === undefined) throw signInRequired();
  }

  makeTransport(): Transport {
    const { url } = this.input;
    // The SDK sends the stored token itself. The owner's headers must not go
    // through `requestInit`: that is also merged into the discovery, token and
    // refresh calls, which go to other origins.
    return new OAuthTransport(url, { authProvider: this, fetch: this.fetchFor(url) }, (run, entry) => this.runSend(run, entry)) as unknown as Transport;
  }

  private remember(...values: (string | undefined)[]): void {
    for (const value of values) if (value !== undefined && value !== "" && !this.input.secrets.includes(value)) this.input.secrets.push(value);
  }

  /** One `send`: holds the gate once a 401 needs a refresh, and turns a lost sign-in into `sign_in_required`. */
  private async runSend<T>(run: () => Promise<T>, entry: "send" | "stream"): Promise<T> {
    // The SDK calls `send` again after it refreshed; that call is part of this one.
    // A stream it opens is not: it can outlive the `send` that started it.
    const current = this.sends.getStore();
    if (entry === "send" && current !== undefined && !current.done) return run();
    const context: SendContext = { done: false, ...(current === undefined ? {} : { parent: current }) };
    try {
      return await this.sends.run(context, run);
    } catch (error) {
      throw this.translate(error);
    } finally {
      context.done = true;
      context.release?.();
    }
  }

  private translate(error: unknown): unknown {
    if (error instanceof McpLaunchError) return error;
    // A 401 after the SDK refreshed (or with nothing to refresh with): the grant is no good.
    if (error instanceof StreamableHTTPError && error.code === 401) {
      this.forgetTokens();
      return signInRequired();
    }
    // The SDK already forgot the tokens for these, and the sign-in is what is left.
    if (
      error instanceof UnauthorizedError ||
      error instanceof InvalidGrantError ||
      error instanceof InvalidClientError ||
      error instanceof UnauthorizedClientError
    ) {
      return signInRequired();
    }
    return error;
  }

  private fetchFor(serverUrl: URL): typeof fetch {
    const { baseFetch, headers: staticHeaders } = this.input;
    return async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : String(input));
      const own = target.origin === serverUrl.origin;
      const headers = new Headers(init?.headers);
      if (own) for (const [name, value] of Object.entries(staticHeaders)) headers.set(name, value);
      let response: Response;
      try {
        response = await baseFetch(input, { ...init, headers });
      } catch (error) {
        if (!own) this.noteFailure(error);
        throw error;
      }
      if (!own) {
        if (response.status >= 500) this.noteFailure(new PontixError("upstream_unavailable", `The sign-in server answered HTTP ${response.status}.`, { upstreamStatus: response.status }));
        return response;
      }
      if (response.status !== 401 || target.href !== serverUrl.href) return response;
      return this.recoverFrom401(response, input, init, headers);
    };
  }

  private noteFailure(error: unknown): void {
    this.refreshFailure =
      error instanceof PontixError ? error : new PontixError("upstream_unavailable", "The sign-in server could not be reached to refresh the token.");
  }

  /**
   * The server refused the token. Refreshing is serialised: the first request
   * to be refused keeps the gate until its `send` is over (so the SDK's refresh
   * and retry happen inside it). One refused later waits, and when it gets in
   * and the stored token is no longer the one it used, somebody refreshed
   * meanwhile, so it just repeats the request with the new token. It never
   * spends the refresh token a second time.
   */
  private async recoverFrom401(response: Response, input: Parameters<typeof fetch>[0], init: RequestInit | undefined, headers: Headers): Promise<Response> {
    const context = this.sends.getStore();
    if (context === undefined || context.done || holdsGate(context)) return response;
    context.release = await this.gate.acquire();
    const current = (await this.tokens())?.access_token;
    const used = /^Bearer (.*)$/i.exec(headers.get("authorization") ?? "")?.[1];
    if (current === undefined || current === used) return response;
    await response.body?.cancel().catch(() => undefined);
    headers.set("authorization", `Bearer ${current}`);
    return this.input.baseFetch(input, { ...init, headers });
  }
}

type SendRunner = <T>(run: () => Promise<T>, entry: "send" | "stream") => Promise<T>;

class OAuthTransport extends StreamableHTTPClientTransport {
  constructor(
    url: URL,
    options: ConstructorParameters<typeof StreamableHTTPClientTransport>[1],
    private readonly runSend: SendRunner,
  ) {
    super(url, options);
    // The stream the SDK reopens in the background after it drops can be refused
    // too, and refreshes on its own, outside any `send`. It is one more way in,
    // so it takes the same gate; two refreshes at once would replay a refresh token.
    // This is an internal of the SDK (pinned to 1.32): if it is not there, only that case goes unguarded.
    const internals = this as unknown as { _startOrAuthSse?: (options: unknown) => Promise<void> };
    const original = internals._startOrAuthSse;
    if (typeof original === "function") internals._startOrAuthSse = (streamOptions) => this.runSend(() => original.call(this, streamOptions), "stream");
  }

  override async send(...args: Parameters<StreamableHTTPClientTransport["send"]>): Promise<void> {
    return this.runSend(() => super.send(...args), "send");
  }
}
