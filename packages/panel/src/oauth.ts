import { createHash, randomBytes } from "node:crypto";
import type { PanelOAuth } from "./modules.js";

/**
 * RFC 6749 authorization code with PKCE (RFC 7636), and nothing else.
 *
 * Whatever a particular provider needs beyond that arrives in the connector's
 * declaration, which is what keeps this reusable across providers instead of
 * becoming one provider's feature that happens to live in the panel. Nothing
 * here imports adapter code: the declaration is data that `conduit inspect`
 * hands over.
 */

/** Where the provider sends the browser back to. Also part of `redirect_uri`. */
export const CALLBACK_PATH = "/oauth/callback";

/**
 * Long enough for a person to read a consent screen and back out of it, short
 * enough that a link left in a tab is not a standing way to write a credential.
 */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * More than one operator could ever have in flight. It exists so the map has a
 * ceiling that does not depend on how often the start route is called.
 */
const MAX_PENDING = 32;

/** The address the panel actually bound, as `server.address()` reported it. */
export interface BoundAddress {
  readonly host: string;
  readonly port: number;
}

/**
 * The URL the provider redirects to, built from the bound address.
 *
 * A wildcard bind becomes `127.0.0.1`: providers refuse a wildcard, and the
 * loopback address is where the operator's browser reaches the panel from the
 * same machine. A bare IPv6 literal needs brackets to be a URL host at all.
 */
export function redirectUriFor(bound: BoundAddress): string {
  const wildcard = bound.host === "0.0.0.0" || bound.host === "::";
  const host = wildcard ? "127.0.0.1" : bound.host.includes(":") ? `[${bound.host}]` : bound.host;
  return `http://${host}:${bound.port}${CALLBACK_PATH}`;
}

interface Pending {
  readonly moduleId: string;
  readonly verifier: string;
  readonly expiresAt: number;
}

export interface PendingOptions {
  /** Injected so expiry is testable without faking timers. */
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxPending?: number;
}

/**
 * The authorizations that have been started and not yet come back.
 *
 * This is what protects the callback route. That route cannot ask for a
 * session — the redirect from the provider is a cross-site navigation, so a
 * `SameSite=Strict` cookie is not sent — which leaves `state` as the only thing
 * standing between the route and someone writing a credential by guessing a
 * string. So it is unguessable, bound to one module, discarded on first
 * lookup, and short lived.
 */
export class PendingAuthorizations {
  readonly #entries = new Map<string, Pending>();
  readonly #now: () => number;
  readonly #ttlMs: number;
  readonly #max: number;

  constructor(options: PendingOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#ttlMs = options.ttlMs ?? STATE_TTL_MS;
    this.#max = options.maxPending ?? MAX_PENDING;
  }

  get size(): number {
    return this.#entries.size;
  }

  /** Mints the secrets for one sign-in. The verifier never leaves this object except through `redeem`. */
  begin(moduleId: string): { state: string; verifier: string; challenge: string } {
    this.#sweep();
    // Oldest first: a `Map` iterates in insertion order. Dropping the oldest
    // costs an abandoned sign-in its link, which is the cheapest thing to lose.
    while (this.#entries.size >= this.#max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }

    const state = randomBytes(32).toString("base64url");
    // 32 bytes is 43 characters, inside the 43-128 RFC 7636 allows.
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    this.#entries.set(state, { moduleId, verifier, expiresAt: this.#now() + this.#ttlMs });
    return { state, verifier, challenge };
  }

  /**
   * Looks a state up and forgets it, in that order and unconditionally.
   *
   * Deleting before anyone reads the answer is what makes the state single use
   * even when the exchange that follows fails: a failed attempt must not leave
   * a link that can be tried again. A `Map` lookup compares nothing byte by
   * byte, so there is no comparison whose timing could be measured.
   */
  redeem(state: string): { moduleId: string; verifier: string } | undefined {
    this.#sweep();
    const found = this.#entries.get(state);
    this.#entries.delete(state);
    if (found === undefined) return undefined;
    return { moduleId: found.moduleId, verifier: found.verifier };
  }

  #sweep(): void {
    const now = this.#now();
    for (const [state, entry] of this.#entries) {
      if (entry.expiresAt <= now) this.#entries.delete(state);
    }
  }
}

/**
 * Both endpoints must be `https`, and this is checked rather than assumed.
 *
 * The authorization URL carries a client id and the token URL carries a client
 * secret, so a declaration naming `http` would put one of them on the wire in
 * cleartext, and one naming a scheme like `javascript:` would not be an
 * endpoint at all. The parameter ordering below already treats the declaration
 * as data worth constraining; a threat model applied to half a surface is worse
 * than none, because it tells the next reader the whole surface was considered.
 */
function mustBeHttps(raw: string, which: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OAuthDeclarationError(`The ${which} is not a URL.`);
  }
  if (url.protocol !== "https:") {
    throw new OAuthDeclarationError(`The ${which} must be https, and this one is ${url.protocol.replace(":", "")}.`);
  }
  return url;
}

/** The connector declared an endpoint the panel will not send a credential to. */
export class OAuthDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthDeclarationError";
  }
}

/**
 * Both endpoints, checked before a flow starts.
 *
 * Called on its own so a declaration this panel will not send a credential to
 * is refused before any state is minted, rather than throwing halfway through.
 */
export function checkEndpoints(spec: PanelOAuth): void {
  mustBeHttps(spec.authorizationUrl, "authorization URL");
  mustBeHttps(spec.tokenUrl, "token URL");
}

export interface AuthorizationParams {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly challenge: string;
}

/**
 * The URL the operator's browser is sent to.
 *
 * The declaration's extras are written first and the protocol's own parameters
 * after, so the protocol always wins. A declaration that could set
 * `redirect_uri` would be a way to send an authorization code to somebody
 * else's server, and the declaration is data from outside this package.
 */
export function authorizationUrl(spec: PanelOAuth, params: AuthorizationParams): string {
  const url = mustBeHttps(spec.authorizationUrl, "authorization URL");
  for (const [name, value] of Object.entries(spec.extraAuthorizationParams ?? {})) {
    url.searchParams.set(name, value);
  }
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", spec.scopes.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.challenge);
  // Never `plain`: that sends the verifier's value as the challenge, which
  // protects nothing against anyone who can read the authorization request.
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export type ExchangeFailure = "refused" | "no_refresh_token" | "unreachable";

/**
 * Why a code did not become a refresh token.
 *
 * Typed because the three causes need three different sentences: a refusal is
 * the provider saying no, an unreachable endpoint is a network problem, and a
 * missing refresh token is a success that is not one. The message never carries
 * anything taken from the response, because this ends up on a page.
 */
export class OAuthExchangeError extends Error {
  constructor(
    readonly kind: ExchangeFailure,
    /** The provider's own `error` code, only when it is a plain token. */
    readonly detail?: string,
  ) {
    super(
      kind === "refused"
        ? "The token endpoint refused the authorization code."
        : kind === "no_refresh_token"
          ? "The token endpoint returned no refresh token."
          : "The token endpoint could not be reached.",
    );
    this.name = "OAuthExchangeError";
  }
}

export interface ExchangeParams {
  readonly clientId: string;
  /** Sent only when there is one: a public client has none to send. */
  readonly clientSecret?: string | undefined;
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
}

const EXCHANGE_TIMEOUT_MS = 15_000;
const PLAIN_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

/** Trades the code for a refresh token. */
export async function exchangeCode(spec: PanelOAuth, params: ExchangeParams): Promise<{ refreshToken: string }> {
  // `URLSearchParams` rather than concatenation: it encodes a secret that
  // contains `&`, `=` or a space, and concatenation would split it into
  // parameters nobody sent.
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.verifier,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
  });
  if (params.clientSecret !== undefined && params.clientSecret !== "") {
    body.set("client_secret", params.clientSecret);
  }

  const endpoint = mustBeHttps(spec.tokenUrl, "token URL").toString();

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      // A redirect from a token endpoint would carry the client secret to
      // wherever it points, and a hung one would hold the browser's tab open.
      redirect: "error",
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch {
    throw new OAuthExchangeError("unreachable");
  }

  // Read as text and parsed here rather than through `response.json()`,
  // because the two failures that call hides are not the same failure. The
  // timeout and the connection both still apply while the body streams: a read
  // that fails is the endpoint not answering, while a body that is not JSON is
  // the endpoint answering something this code cannot use. Collapsing them
  // tells the operator their code was refused when the endpoint actually hung,
  // which is the misdiagnosis the typed failure exists to prevent.
  let raw: string;
  try {
    raw = await response.text();
  } catch {
    throw new OAuthExchangeError("unreachable");
  }

  const parsed = asObject(raw);
  if (!response.ok || parsed === undefined) {
    const code = parsed?.["error"];
    throw new OAuthExchangeError("refused", typeof code === "string" && PLAIN_TOKEN.test(code) ? code : undefined);
  }

  const token = parsed["refresh_token"];
  if (typeof token !== "string" || token === "") throw new OAuthExchangeError("no_refresh_token");
  return { refreshToken: token };
}

function asObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A provider-reported `error` is shown only when it is a plain token. */
export function plainErrorCode(value: string | null): string | undefined {
  return value !== null && PLAIN_TOKEN.test(value) ? value : undefined;
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * The page the browser lands on after the provider redirects back.
 *
 * Its own small page because this URL is opened by the browser itself, not by
 * the panel's script, so there is nothing to render JSON. No script at all: the
 * panel's policy forbids inline scripts, and there is nothing here to run.
 */
export function resultPage(title: string, message: string): string {
  const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escape(title)}</title></head>` +
    `<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">` +
    `<h1 style="font-size: 1.25rem">${escape(title)}</h1><p>${escape(message)}</p></body></html>`
  );
}
