import { createHash, randomBytes } from "node:crypto";
import type { OAuthSpec } from "./adapter.js";

/**
 * RFC 6749 authorization code with PKCE (RFC 7636), and nothing else.
 *
 * Whatever a particular provider needs beyond that arrives in the connector's
 * declaration, which is what keeps this reusable across providers instead of
 * becoming one provider's feature that happens to live in the panel. Nothing
 * here imports adapter code: the declaration is data that `pontix inspect`
 * hands over.
 *
 * It lives in core so the panel's HTTP callback and the CLI's driven-browser
 * login share one implementation; each supplies its own redirect URI.
 */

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

interface Pending {
  readonly moduleId: string;
  readonly verifier: string;
  readonly account: string | undefined;
  readonly context: unknown;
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
  begin(moduleId: string, account?: string, context?: unknown): { state: string; verifier: string; challenge: string } {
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
    this.#entries.set(state, { moduleId, verifier, account, context, expiresAt: this.#now() + this.#ttlMs });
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
  redeem(state: string): { moduleId: string; verifier: string; account?: string; context?: unknown } | undefined {
    this.#sweep();
    const found = this.#entries.get(state);
    this.#entries.delete(state);
    if (found === undefined) return undefined;
    return {
      moduleId: found.moduleId,
      verifier: found.verifier,
      ...(found.account === undefined ? {} : { account: found.account }),
      ...(found.context === undefined ? {} : { context: found.context }),
    };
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

/** The connector declared an OAuth endpoint or value a client will not send a credential to. */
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
export function checkEndpoints(spec: OAuthSpec): void {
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
export function authorizationUrl(spec: OAuthSpec, params: AuthorizationParams): string {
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
export async function exchangeCode(spec: OAuthSpec, params: ExchangeParams): Promise<{ refreshToken: string }> {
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

/**
 * The client id for a declaration: its literal `clientId` when it has one, else
 * whatever `getField` returns for `clientIdField`. One place for the rule, so
 * the panel's two entry points and the CLI cannot drift apart on it. A literal
 * empty string is returned as is and refused by the caller, like a missing one.
 */
export function resolveClientId(
  spec: OAuthSpec,
  getField: (field: string) => string | undefined,
): string | undefined {
  return spec.clientId ?? (spec.clientIdField === undefined ? undefined : getField(spec.clientIdField));
}

const CUSTOM_SCHEME_HINT = "a custom app scheme such as com.example.app://callback";

/**
 * Whether a declaration is internally consistent and safe to act on.
 *
 * Exactly one of `clientId` and `clientIdField`, because both would leave it
 * ambiguous which is the client and neither would leave no client at all. A
 * declared `redirectUri` must be a custom scheme: an http(s) redirect declared
 * by data from outside this package could send an authorization code to
 * somebody else's server, while a custom scheme is caught locally by a browser
 * this process drives and reaches no network server.
 */
export function validateOAuthSpec(spec: OAuthSpec): void {
  if (spec.clientId === "") {
    throw new OAuthDeclarationError(
      "The declaration sets clientId to an empty string; omit it, or give the literal client id.",
    );
  }
  const hasLiteral = spec.clientId !== undefined;
  const hasField = spec.clientIdField !== undefined;
  if (hasLiteral === hasField) {
    throw new OAuthDeclarationError(
      hasLiteral
        ? "The declaration sets both clientId and clientIdField; exactly one is allowed."
        : "The declaration sets neither clientId nor clientIdField; exactly one is required.",
    );
  }
  if (spec.redirectUri === undefined) return;

  let url: URL;
  try {
    url = new URL(spec.redirectUri);
  } catch {
    throw new OAuthDeclarationError(`The redirect URI is not a URL; it must be ${CUSTOM_SCHEME_HINT}.`);
  }
  const scheme = url.protocol.replace(":", "");
  // A redirect the browser can hand back locally is a *hierarchical* custom app
  // scheme — `com.example.app://callback`, which parses to a real authority.
  // Two things are refused. http(s) and the other network schemes could carry
  // an authorization code off the machine. The opaque pseudo-schemes
  // (`javascript:`, `data:`, …) are not an app callback at all and only ever
  // smuggle something executable onto a page; they parse to an empty host. The
  // host is read off the parsed URL rather than from the raw string, so a `://`
  // sitting inside an opaque body cannot pass for an authority.
  if (FORBIDDEN_REDIRECT_SCHEMES.has(scheme) || url.hostname === "") {
    throw new OAuthDeclarationError(`The redirect URI must be ${CUSTOM_SCHEME_HINT}, not ${scheme}.`);
  }
}

/**
 * Schemes a `redirectUri` may never use: http(s) and the other network schemes
 * could send a code to another host, and the pseudo-schemes carry code. The
 * empty-host check in `validateOAuthSpec` catches the opaque ones
 * (`javascript:`, `data:`), which parse without an authority; this set also
 * refuses the hierarchical ones (`file://`, `ftp://`) that do parse one.
 */
const FORBIDDEN_REDIRECT_SCHEMES: ReadonlySet<string> = new Set([
  "http",
  "https",
  "file",
  "ftp",
  "ws",
  "wss",
  "data",
  "javascript",
  "blob",
  "about",
  "vbscript",
]);
