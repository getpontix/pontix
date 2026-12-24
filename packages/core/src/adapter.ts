import type { z } from "zod";
import type { CredentialSpec, ResolvedCredentials } from "./credentials.js";
import type { FileStore } from "./files.js";
import type { Logger } from "./logger.js";
import type { RateLimiter } from "./rate-limit.js";

/**
 * The contract every connector implements.
 *
 * An adapter describes *what* it can do; it never imports the MCP SDK and
 * never speaks the protocol. `@pontix/mcp-runtime` turns this declaration
 * into a server. That separation is the whole point of the project: upstream
 * services break often, and when one does, only its adapter changes.
 */
export interface Adapter<TSession extends AdapterSession = AdapterSession> {
  /** Stable identifier, lowercase. Becomes the MCP tool prefix: `wallapop_search_listings`. */
  readonly id: string;
  readonly displayName: string;
  /** Link to the service, so users can check its terms before enabling the adapter. */
  readonly homepage: string;
  /** Where the data comes from. Declared, not hidden — it sets the maintenance expectation. */
  readonly sourceKind: AdapterSourceKind;
  /**
   * What kind of service this is, for anything that groups connectors.
   *
   * Declared by the adapter rather than inferred from its id, because the thing
   * that knows a supermarket from a padel court is the module, and a catalogue
   * that has to keep its own table of ids stops being a catalogue.
   */
  readonly category: AdapterCategory;
  /**
   * Where the service is, when it is anywhere in particular.
   *
   * Optional, and absent is a real answer rather than a gap to fill: a
   * connector can serve half of Europe or no country at all, and a catalogue
   * that grouped it under one would hide it from most of the people it works
   * for. Declare it only when the service itself is national.
   */
  readonly country?: CountryCode;
  readonly credentials: CredentialSpec;
  /**
   * How a person can obtain this connector's refresh token in a browser, when
   * the service signs in with OAuth.
   *
   * Optional, and absent means the connector has no browser sign-in to offer —
   * every other connector authenticates with a cookie or a key the operator
   * pastes. Declared as data rather than as a function so that something which
   * must never load adapter code can still read it: see `OAuthSpec`.
   */
  readonly oauth?: OAuthSpec;
  /**
   * How a person signs in on the service's own website, when what Pontix needs
   * is one field of a response that site's sign-in produces.
   *
   * For a service whose sign-in cannot be driven from a server (a reCAPTCHA, a
   * code sent by SMS) but whose session can be kept alive with a token the site
   * hands the browser. `pontix login <module>` opens a visible browser at
   * `startUrl`; the person signs in themselves; Pontix watches for the one
   * response named by `capture`, reads the one JSON field it names, stores it
   * in the declared credential and closes the browser.
   *
   * Optional, and absent means the connector has no such sign-in. Declared as
   * data, never as a function, for the same reason as `oauth`: no adapter code
   * ever runs in or near the browser. See `BrowserLoginSpec`. `interactiveLogin`
   * wins when a connector declares both.
   */
  readonly browserLogin?: BrowserLoginSpec;
  /**
   * The https origins this connector may open in a real browser to run its data
   * calls, when the site only answers a browser that loads it and runs its
   * JavaScript (bot protection that a plain request never passes).
   *
   * Optional, and absent means the connector never gets `context.browser`.
   * Declared as data so the host can read it without loading adapter code, like
   * `browserLogin`. Each entry is a bare origin (`"https://www.example.test"`:
   * https, no path, query, fragment or credentials), the list is not empty and
   * has no duplicates; `validateBrowserOrigins` (in `@pontix/core`) enforces it.
   * See `BrowserHost`.
   */
  readonly browserOrigins?: readonly string[];
  /**
   * A human check the site shows to the Pontix browser (a CAPTCHA-style
   * challenge such as Cloudflare Turnstile) that the OWNER passes once, by hand,
   * in the Pontix browser. Pontix never solves, clicks or bypasses it.
   *
   * Optional, and absent means the connector has no such check. Requires
   * `browserOrigins`: `url` must be on one of them. Declared as data, like
   * `browserLogin`, so the panel can offer the owner the check without loading
   * adapter code. It is only for a connector without credentials and without a
   * `browserLogin` (the same for everyone): the shared default context below
   * cannot keep two accounts apart. A connector that declares it runs its browser pages in the
   * browser's default context (the window the owner sees), and needs the
   * browser service rather than a locally started Chrome. See `HumanCheckSpec`.
   */
  readonly humanCheck?: HumanCheckSpec;
  /**
   * Where a site's own page keeps the token its API calls are signed with, so
   * the runtime can sign `BrowserPage.fetch` calls with it. For a site whose
   * single-page app holds an access token in `localStorage` or `sessionStorage`
   * and sends it to its API as `Authorization`.
   *
   * Optional, and absent means the runtime adds no header. Requires
   * `browserOrigins` (the page and every host must be declared there). Declared
   * as data: the runtime reads exactly this storage key inside the page and adds
   * the header itself, so **the adapter never sees the token**. See
   * `BrowserAuthSpec`; `validateBrowserAuth` (in `@pontix/core`) enforces it.
   */
  readonly browserAuth?: BrowserAuthSpec;
  /**
   * Whether the service allows only one live connection per account.
   *
   * Declared by a connector whose upstream kills a session that is used from
   * two connections at once (Telegram's user API does). Pontix then holds at
   * most one open session per account across every `pontix serve` process on the
   * machine: a process that cannot take it reports the account as unavailable,
   * and opens it as soon as the other lets go.
   *
   * Optional, and absent means false: nothing about a connector that does not
   * declare it changes. It is data, not a function, like `oauth`.
   */
  readonly exclusiveSession?: boolean;
  /**
   * Signs the person in at the terminal, when that takes more than pasting a
   * value: a code sent by SMS, a QR code to scan, a notice to accept.
   *
   * Optional, and absent means `pontix login` has nothing interactive to run
   * for this connector. `pontix login <module>` calls it with a terminal
   * `LoginIO` and stores what it returns. **This is the whole contract:**
   *
   * - `current` holds the declared credential fields that already resolve for
   *   the account being signed in (the store first, then the environment); a
   *   field with no value anywhere is `undefined`. Use it to skip a question
   *   the person already answered, never to print a value.
   * - Return **only declared** credential field names, each with a **non-empty**
   *   value. The CLI refuses anything else before storing a thing, with the
   *   same checks as `persistCredential`.
   * - The CLI stores the returned values; the adapter never receives the
   *   store. A field whose current value comes from the environment is refused
   *   (a stored value would silently shadow the variable), so ask the person to
   *   unset it instead of returning it.
   * - Never print a secret, through `io` or anywhere else: the CLI prints the
   *   names of what it stored and nothing else. Read secrets with
   *   `ask(…, { secret: true })`.
   * - Stop when `io.signal` aborts (the person pressed Ctrl-C), and throw to
   *   give up: nothing is stored then.
   */
  interactiveLogin?(
    io: LoginIO,
    current: Readonly<Record<string, string | undefined>>,
  ): Promise<Readonly<Record<string, string>>>;
  /**
   * When a live account last confirmed this connector's field names.
   *
   * `YYYY-MM-DD`, or absent. Absent is the honest default and it means
   * something specific: the endpoints may be right and the **field names are
   * still guesses**, because these APIs publish no schema and a captured
   * request says nothing about the response. A connector in that state answers
   * a first call with `upstream_changed` about as often as not, and the person
   * deciding whether to enable it deserves to know before they try.
   *
   * Set it from a `pontix capture <module>` run against a real account, and
   * only then. It is a claim about evidence, so a date nobody can point at is
   * worse than none.
   */
  readonly verifiedAt?: string;
  readonly tools: readonly ToolDefinition<TSession, z.ZodTypeAny>[];

  /** Builds an authenticated session. Called once per server start. */
  createSession(context: AdapterContext): Promise<TSession>;
}

/**
 * What an interactive login may use to talk to the person, and nothing else.
 *
 * Handed to `Adapter.interactiveLogin` by `pontix login`. It is a terminal's
 * worth of capabilities and no more: an adapter that needs a browser or a file
 * is not an interactive login.
 */
export interface LoginIO {
  /** Prints a paragraph. */
  say(text: string): void;
  /** Asks a question. `secret` reads the answer without echoing it. */
  ask(prompt: string, options?: { secret?: boolean }): Promise<string>;
  /** Asks for an explicit yes; anything else is a no. */
  confirm(prompt: string): Promise<boolean>;
  /** Renders a QR code for the payload in the terminal, and the payload itself as text. */
  showQr(payload: string): void;
  /** Aborted when the person presses Ctrl-C. */
  readonly signal: AbortSignal;
  /**
   * The language the person reads, as a short lowercase code (`"es"`), `"en"`
   * when nobody said. Everything `say`, `ask` and `confirm` print should be in
   * it where the adapter can, and in English where it cannot: the same shape as
   * a tool's `descriptions`, where a missing locale falls back to the plain text.
   */
  readonly locale: string;
}

/**
 * A sign-in done by the person in a browser, and the one response field Pontix
 * keeps from it. A description and nothing that performs one.
 *
 * **This is the whole contract:**
 *
 * - The browser opens `startUrl` and Pontix only listens: it never clicks,
 *   types or injects script, so a CAPTCHA is solved by the person and never
 *   by Pontix. (Listen-only is the rule for the sign-in. Data calls are a
 *   separate contract, `BrowserHost`, which may run same-origin fetches in a
 *   page for the origins an adapter declares in `browserOrigins`.)
 * - A response is captured when its request method is `capture.method`, its URL
 *   is on the **same origin as `startUrl`**, its path **equals** `capture.path`
 *   (a query string is ignored) and its status is 2xx. Anything else is
 *   ignored, and the wait goes on (a wrong password answers 400 and the person
 *   tries again).
 * - By default (`capture.body: "json"`) the body must be a JSON object;
 *   `capture.field` is a top-level key and its value a non-empty string. A
 *   matching response without it ends the login with an error, because the
 *   service changed and waiting would not help. Only that field is read from the
 *   response; request bodies, cookies, local storage and every other field are
 *   never read, stored or logged.
 * - With `capture.body: "text"` the whole body is the value, for a service that
 *   answers with the token as plain text. That keeps more of the response, so it
 *   is held to more: `Content-Type: text/plain` only (parameters such as a
 *   charset are fine), a single line of visible characters after one trailing
 *   newline, a fixed maximum length, and nothing that looks like HTML. Anything
 *   else on the matching response ends the login with an error and stores
 *   nothing. `capture.field` must be absent.
 * - The value is written to the credential named by `capture.into`, which must
 *   be a declared field. The value is never printed, and never part of an error.
 * - The wait ends when the response is captured, the person closes the window,
 *   or the login times out.
 *
 * `startUrl` must be https, and `validateBrowserLoginSpec` (in `@pontix/core`)
 * enforces the rest before a browser opens.
 *
 * For a service the person hosts, the address is not known when the connector
 * is written. Declare a credential field with `kind: "serverUrl"` and give
 * `startUrl` as `{ from: "serverUrl", path }`: core resolves it against the
 * person's server URL before the browser opens, sub-path included. In that form
 * `capture.path` is relative to the server URL too, so a service served under
 * `/ci/` is captured at `/ci/api/...`. Declaring it without a `serverUrl` field
 * is a declaration error.
 */
export interface BrowserLoginSpec {
  /**
   * Where the browser opens: an https URL, or a path on the person's server URL.
   * Its origin is the only one a response is captured from.
   */
  readonly startUrl: string | { readonly from: "serverUrl"; readonly path: string };
  readonly capture: {
    /** The HTTP method of the request whose response is captured, uppercase: `"POST"`. */
    readonly method: string;
    /**
     * The request's path, exactly, starting with `/`: `"/api/auth/tokens/"`. On the start
     * URL's origin, or on the server URL (sub-path included) when `startUrl` is relative to it.
     */
    readonly path: string;
    /** How the response is read. Absent means `"json"`. */
    readonly body?: "json" | "text";
    /** The top-level key of the JSON response to keep: `"refresh_token"`. Required for `"json"`, absent for `"text"`. */
    readonly field?: string;
    /** The declared credential field it is stored into: `"refreshToken"`. */
    readonly into: string;
  };
}

/**
 * A site that shows a human check to the Pontix browser, and how to tell the
 * owner passed it. `validateHumanCheck` (in `@pontix/core`) enforces the rest.
 */
export interface HumanCheckSpec {
  /** Where to send the owner to pass the check: an https URL on one of the connector's `browserOrigins`. */
  readonly url: string;
  /**
   * The name of the cookie whose presence on `url`'s origin proves the check was
   * passed (`"cf_clearance"` for Cloudflare). Letters, digits and `_-.` only.
   */
  readonly cookie: string;
}

/**
 * The token a site's page keeps for its own API, and which hosts the runtime may
 * send it to. The owner signs in to the site in the Pontix browser as usual; the
 * runtime then reads the value the site stored and signs the connector's
 * `BrowserPage.fetch` calls with it. It is data, not code: the runtime reads
 * only `key` (and the fields named below) and the adapter is never handed the
 * value, which is what makes this safe for a connector written by someone else.
 */
export interface BrowserAuthSpec {
  /** The origin of the page that keeps the token: a bare https origin, one of `browserOrigins`. The fetch must run on a page of it. */
  readonly origin: string;
  /** Which Web Storage area holds it. */
  readonly storage: "localStorage" | "sessionStorage";
  /** The storage key, 1-128 characters of letters, digits and `_ . : @ $ -`. */
  readonly key: string;
  /**
   * Where the token is inside the value, when the value is JSON: dot-separated
   * member names, at most 5 deep (`"accessToken"`, `"auth.accessToken"`).
   * Absent means the value itself is the token.
   */
  readonly jsonPath?: string;
  /**
   * Where the token's expiry is in that JSON value (same path syntax; needs
   * `jsonPath`). Read as unix seconds or milliseconds (a number below 1e11 is
   * seconds), or as an ISO 8601 date string. When it has passed, the runtime
   * reloads the page once, waits for the site to renew the token, and retries.
   */
  readonly expiresPath?: string;
  /** The header that carries it. Only `"authorization"`, which is also the default. */
  readonly header?: "authorization";
  /** The word before the token (`"Bearer"`). Absent means the raw token is sent. */
  readonly scheme?: string;
  /**
   * The https origins that receive the header, 1 to 4, each also listed in
   * `browserOrigins`, each a real domain name (no IP address, no `localhost`).
   * A fetch to any other origin goes without it.
   */
  readonly hosts: readonly string[];
  /**
   * Bare https origins the site's sign-in passes through, 1 to 4 (an OAuth
   * host such as `https://auth.example.com`), each a real domain name. The
   * site's page navigates there in place while the owner signs in, so a page on
   * one of them means a sign-in is in progress: a connection test answers
   * `auth_required` instead of opening a second page, and the panel's "open
   * browser" focuses that page. Pontix never reads a token from, fetches on or
   * navigates one of these pages; it only recognizes the tab. They need not be
   * in `browserOrigins`, which gates what the connector may open and fetch.
   */
  readonly signInOrigins?: readonly string[];
}

/**
 * A description of an OAuth 2.0 authorization-code sign-in, and nothing that
 * performs one.
 *
 * It is a declaration because it crosses the `pontix inspect` boundary to a
 * panel that must never load adapter code: the panel runs the flow, as a plain
 * RFC 6749 + PKCE client, from this description alone. That is also why it
 * carries no secret and no value of any credential — only where to send
 * the person and which credential fields to read and write.
 *
 * The `*Field` members are the **logical** names from `credentials.fields`
 * (`"clientId"`), not the environment variables behind them (`PONTIX_…`).
 * An env var is one of several places a credential can live, and the panel
 * resolves where from the same `CredentialSpec` every other consumer uses;
 * naming the variable here would give that decision a second owner.
 */
export interface OAuthSpec {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly scopes: readonly string[];
  /**
   * The credential field holding the operator's own client id, for providers
   * where each user registers a client (Google). Exactly one of this and
   * `clientId` is present; `validateOAuthSpec` enforces it.
   */
  readonly clientIdField?: string;
  /**
   * A literal, public client id, for app clients that are not per-user (for
   * example an official mobile app's `ios`). It is not a secret: it is sent in
   * every authorization URL. Exactly one of this and `clientIdField` is present.
   */
  readonly clientId?: string;
  /**
   * A fixed, custom-scheme redirect such as `com.example.app://callback`, for
   * providers that accept only the app's own scheme. When present, the connector
   * is captured by the driven-browser login path and never by the panel's HTTP
   * callback.
   *
   * It must not be http(s). The declaration is data from outside this package,
   * and a declared http(s) redirect could send an authorization code to
   * somebody else's server, which is why the protocol code never lets a
   * declaration set `redirect_uri` over HTTP. A custom scheme is caught locally
   * by the browser this process drives and reaches no network server, so it is
   * safe, and it is used only by that path. `validateOAuthSpec` enforces this.
   */
  readonly redirectUri?: string;
  /**
   * Optional because a desktop client is a public client: Google's own
   * installed-app documentation makes the secret optional on the token
   * exchange, and a provider that issues none should not have to invent a field.
   */
  readonly clientSecretField?: string;
  /** The credential field the refresh token obtained by the flow is written into. */
  readonly refreshTokenField: string;
  /**
   * Parameters a provider wants on the authorization request that RFC 6749 does
   * not define, such as `prompt: "consent"`.
   *
   * Data, so the panel stays one generic client: the alternative is a branch
   * per provider in code that is supposed to know none of them, and each quirk
   * would then be found in the panel instead of next to the adapter it belongs to.
   */
  readonly extraAuthorizationParams?: Readonly<Record<string, string>>;
}

/**
 * How an adapter obtains data, from most to least stable. Anything below
 * `official_api` can break without warning and must be labelled as such.
 */
export type AdapterSourceKind = "official_api" | "authorized_export" | "private_api" | "browser_automation";

/**
 * A closed set, so every consumer can label all of them and none has to guess.
 * Add a member here before adding a connector that needs it.
 */
export type AdapterCategory =
  | "supermarket"
  | "marketplace"
  | "sport"
  | "telco"
  | "delivery"
  | "utility"
  | "transport"
  | "calendar"
  | "messaging"
  | "jobs"
  | "developer"
  | "infrastructure"
  | "search"
  | "productivity"
  | "other";

/**
 * ISO 3166-1 alpha-2, uppercase. A closed set, like `AdapterCategory` and for
 * the same reason: the field exists so a catalogue can group by it, and a
 * grouping is worth exactly as much as the guarantee that `ES`, `es` and `ESP`
 * cannot all arrive to mean Spain. A branded string would move that check to a
 * cast at the point of declaration, which is the one place nobody re-reads.
 *
 * Add a member here before adding a connector that needs it.
 */
export type CountryCode = "ES";

export interface AdapterContext {
  readonly credentials: ResolvedCredentials;
  readonly logger: Logger;
  readonly limiter: RateLimiter;
  /**
   * Saves a credential the upstream changed while the session was running — a
   * rotated refresh token, a renewed session string — so the next start (and
   * the next reload) begins with the new value instead of the one that is no
   * longer valid.
   *
   * **This is the whole contract.** An adapter never receives the credential
   * store, only this call, and it is not a way to configure anything:
   *
   * - **Throws** (`invalid_input`) for a `field` the adapter did not declare in
   *   its credential spec, and for an empty `value`. Both are programming errors.
   * - **Refuses, with a warning, and resolves** when the field's current value
   *   comes from the environment (a stored value would silently shadow the
   *   variable), when there is no credential store, and when the session is no
   *   longer served (its module was switched off or its account removed). The
   *   value is never logged.
   * - **Logs a warning and resolves** when the store cannot be written (lock
   *   timeout, I/O): the rotation is then lost for the next start, but the call
   *   that rotated it is not failed.
   * - Writing the value the session already holds is a no-op.
   * - `credentials` on this context stays frozen as it was resolved; the adapter
   *   keeps the new value itself.
   * - The write never makes this session log in again. A write by a session
   *   that a reload has since replaced does: the new session then starts from
   *   the stored value.
   *
   * Concurrent refreshes inside one adapter are the adapter's to serialize.
   */
  persistCredential(field: string, value: string): Promise<void>;
  /**
   * Where a connector keeps a file for its owner to collect (a downloaded
   * attachment, say). See `FileStore`: the adapter never sees a path, it hands
   * over bytes and gets back a link.
   *
   * **Refuses** by throwing `not_supported` when this process is not serving
   * (`pontix check`, `pontix capture`): there is nobody to collect the file.
   * Throws `FileTooLargeError` past the operator's size cap and
   * `FileStoreFullError` when the whole store is at its cap, and leaves nothing
   * behind when either does (both are `invalid_input`: do not retry in a loop). Throws `invalid_input` when the operator's file
   * settings are malformed or the store cannot be prepared (see `FileStore`),
   * and `upstream_unavailable` if no free name could be allocated (retryable).
   * A source stream not read to its end is closed on every refusal.
   *
   * It also reads, but only what the owner uploaded for this connector from the
   * panel: `files.list()` names those uploads and `files.open(ref)` streams one
   * (read-only; an adapter cannot write, rename or delete an upload, and cannot
   * see another connector's or account's). Both throw `not_supported` where
   * this process serves no files and `invalid_input` for malformed file
   * settings; `open` also throws `invalid_input` for a ref that is not one of
   * this area's uploads (including one the owner deleted since it was listed).
   * Treat an upload's `name` and `mimeType` as untrusted labels.
   */
  readonly files: FileStore;
  /**
   * A real browser page to run data calls in, for a site that only answers a
   * browser. See `BrowserHost` for the whole contract.
   *
   * Present only when the connector declared `browserOrigins` **and** this
   * process has a browser configured (`PONTIX_LOGIN_CDP_URL`, or a Chrome it can
   * start). Otherwise it is `undefined`: check for it and answer with a clear
   * error, as the connector cannot work without one.
   */
  readonly browser?: BrowserHost;
}

/**
 * A real browser an adapter may open pages in, and nothing else.
 *
 * **This is the whole contract:**
 *
 * - `open(url)` opens a page, navigates it to `url` and waits for it to load,
 *   so the site's own JavaScript runs as it does for a person. The origin of
 *   `url` must be one of the connector's declared `browserOrigins`; any other
 *   throws `invalid_input` and nothing is opened. Throws `not_supported` when
 *   no browser is available, and `upstream_unavailable` when the page does not
 *   load.
 * - The pages of one connector share one browser context for as long as the
 *   server runs, so the cookies the site sets persist between calls. Nothing is
 *   shared with another connector. (A connector that declares `humanCheck` uses
 *   the browser's default context instead, the window the owner sees.)
 * - The only thing a page does for an adapter is `fetch`: a request run
 *   **inside the page**, to its own origin or to another declared origin. There
 *   is no way to evaluate script, read cookies, storage or headers, or reach an
 *   origin that was not declared.
 * - The adapter must not use this to forge an anti-bot token, to copy cookies
 *   the browser minted into `session.http`, to hide that the browser is
 *   automated or to solve a CAPTCHA. Navigate, and fetch what the page itself
 *   could fetch. A site that shows a human check is the owner's to pass by hand
 *   in the Pontix browser (`humanCheck`); the adapter still never solves, clicks,
 *   hides or copies anything, and throws `human_check_required` when it lands
 *   on the check (see `BrowserPage.url`).
 */
export interface BrowserHost {
  /** Opens a page on `url` and waits for it to load. Close it when done. */
  open(url: string): Promise<BrowserPage>;
}

/** What `BrowserPage.fetch` may be asked for. */
export interface BrowserFetchInit {
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /**
   * How the response body comes back: `"text"` (the default) in `text`, or
   * `"base64"` in `base64`, for a body that is not text (a PDF, an image).
   * Over 20 MiB either way is refused with `upstream_changed`.
   */
  readonly responseType?: "text" | "base64";
}

/** What `BrowserPage.fetch` answers with: the response as the page saw it. */
export interface BrowserFetchResult {
  readonly status: number;
  /** The `Content-Type` header, or null when the response had none. */
  readonly contentType: string | null;
  /**
   * The body as text. A non-2xx status is returned, not thrown. Empty (not
   * absent, so existing code keeps working) when `responseType` was `"base64"`.
   */
  readonly text: string;
  /** The body's bytes, base64-encoded, present only when `responseType` was `"base64"`. */
  readonly base64?: string;
}

/** A page of the real browser, on one of the connector's declared origins. */
export interface BrowserPage {
  /**
   * The page's URL after it loaded (redirects followed), so an adapter can tell
   * it landed on a challenge page instead of the one it asked for.
   */
  readonly url: string;
  /**
   * Runs `fetch(target, init)` inside the page. `target` is either a path on
   * the page's own origin (a single `/` first; `//host` throws `invalid_input`),
   * sent with the page's cookies, or an absolute https URL whose origin is one
   * of the declared `browserOrigins`: a cross-origin (CORS) request the page
   * itself makes, sent without credentials. Any other target throws
   * `invalid_input`.
   *
   * When the connector declared `browserAuth`, the runtime adds the site's own
   * token as the `authorization` header to a fetch to one of its `hosts`, from
   * a page of its `origin`; any `authorization` header passed here is replaced.
   * With no token in the page it throws `auth_required` (the owner has to sign
   * in to the site in the Pontix browser).
   */
  fetch(target: string, init?: BrowserFetchInit): Promise<BrowserFetchResult>;
  /** Closes this page. The browser and its cookies stay for the next call. */
  close(): Promise<void>;
}

export interface AdapterSession {
  /** Cheap call that proves the credentials still work. */
  healthcheck(): Promise<void>;
  /**
   * Optional. A real, cheap, read-only call that proves the connector can reach
   * the account *now*, for a connector whose `healthcheck` has to stay empty
   * because the session is not the connector's own to open at start (a
   * `browserAuth` connector reads the owner's sign-in in the Pontix browser).
   *
   * Only `pontix check` (the panel's "Test connection") calls it, after
   * `healthcheck`; the server never does, so it costs nothing at start. It
   * throws the same `PontixError` the tools would (`auth_required`,
   * `not_supported`, `upstream_unavailable`).
   */
  verify?(): Promise<void>;
  close(): Promise<void>;
}

/**
 * A single capability exposed to the model.
 *
 * `readOnly` is not documentation — the runtime refuses to register a
 * write-capable tool unless the operator explicitly opted in.
 */
export interface ToolDefinition<TSession extends AdapterSession, TInput extends z.ZodTypeAny> {
  /** Unqualified name, e.g. `search_listings`. The adapter id is prefixed by the runtime. */
  readonly name: string;
  /**
   * What this tool does, written for a model. **This is the contract**: it is
   * what a model reads to decide whether to call the tool, and it stays in
   * English so every model and every contributor reads the same words.
   */
  readonly description: string;
  /**
   * The same thing said for a person, by locale — `{ es: "…" }`.
   *
   * For interfaces a human reads, where a table with translated headings and
   * untranslated values reads broken. Optional, and a locale that is missing
   * falls back to `description` rather than showing nothing.
   *
   * A model never reads these. That is the point of keeping them separate: a
   * translation cannot change what a tool promises, only how it is explained,
   * so a wrong one is a bad label rather than a bad contract.
   */
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly input: TInput;
  readonly readOnly: boolean;
  /**
   * What this tool can return about people other than the operator.
   *
   * Declared, not discovered. A padel match carries the names, emails, phone
   * numbers and levels of the three other players; a marketplace listing
   * carries a seller's name, photos and location. That data is not the
   * operator's to hand anywhere, and what an MCP tool returns goes straight to
   * a model provider — often outside the EU.
   *
   * Absent means **only the operator's own data**, which is the case the
   * household exemption in Article 2(2)(c) covers and what this project is
   * built for. Present names the kinds, in words a person can weigh:
   * `["names", "levels"]`. The runtime leaves such a tool unregistered unless
   * the operator opts in, the same way a write-capable one is left out.
   *
   * Declaring it honestly is the contributor's job, exactly like `sourceKind`.
   * Nothing can detect a missing declaration, which is why it is a rule and
   * not a feature.
   */
  readonly thirdPartyData?: readonly string[];
  /** Optional response cache lifetime. Omit for data that must always be fresh. */
  readonly cacheTtlMs?: number;
  execute(session: TSession, input: z.infer<TInput>, context: AdapterContext): Promise<unknown>;
}

/** Identity helper that keeps `TInput` inferred at the call site. */
export function defineTool<TSession extends AdapterSession, TInput extends z.ZodTypeAny>(
  definition: ToolDefinition<TSession, TInput>,
): ToolDefinition<TSession, TInput> {
  return definition;
}

export function defineAdapter<TSession extends AdapterSession>(adapter: Adapter<TSession>): Adapter<TSession> {
  return adapter;
}
