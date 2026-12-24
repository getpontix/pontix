import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  PontixError,
  browserAuthHeaderValue,
  extractBrowserToken,
  isAllowedBrowserOrigin,
  isSameOriginPath,
  resolveBrowserFetchTarget,
  validateBrowserAuth,
  validateBrowserOrigins,
  type BrowserAuthSpec,
  type BrowserToken,
  type BrowserFetchInit,
  type BrowserFetchResult,
  type BrowserHost,
  type BrowserPage,
} from "@pontix/core";

/**
 * The real browser, as the host drives it: Playwright, loaded only when
 * something needs a browser and never a declared dependency of any package
 * (serving connectors must not carry one). Both `pontix login` and an adapter's
 * `context.browser` start from here, so there is one place that knows how to
 * find a browser: a running one over CDP, or a Chrome started locally.
 */

/**
 * Where a browser that is already running can be driven from, for installs with
 * no display of their own (the Docker sidecar). Unset, a Chrome is launched here.
 */
export const CDP_URL = "PONTIX_LOGIN_CDP_URL";

export const INSTALL_HINT =
  "The browser login needs Playwright, which pontix does not install. Install it where pontix can find it " +
  "(for example: npm install -g playwright-core) and have Google Chrome available, or set PONTIX_LOGIN_BROWSER " +
  "to the path of a Chromium or Chrome executable.";

/** Minimal shapes of what is used from Playwright, so no type package is needed. */
export interface PwRequest {
  url(): string;
  method(): string;
}
export interface PwResponse {
  headers(): Record<string, string>;
  url(): string;
  status(): number;
  request(): PwRequest;
  text(): Promise<string>;
}
export interface PwPage {
  on(event: "response", handler: (response: PwResponse) => void): void;
  on(event: "requestfailed" | "request", handler: (request: PwRequest) => void): void;
  on(event: "close" | "load", handler: () => void): void;
  goto(url: string, options?: { waitUntil?: "load" }): Promise<unknown>;
  reload?(options?: { waitUntil?: "load" }): Promise<unknown>;
  isClosed?(): boolean;
  url?(): string;
  evaluate?<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  waitForLoadState?(state: "load", options?: { timeout?: number }): Promise<unknown>;
  close?(): Promise<void>;
}
export interface PwContext {
  newPage(): Promise<PwPage>;
  /** The pages already open in the context, when the browser can say (only the default window can). */
  pages?(): PwPage[];
  close(): Promise<void>;
}
export interface PwBrowser {
  newPage(): Promise<PwPage>;
  newContext(options?: { viewport?: null }): Promise<PwContext>;
  /** A connected browser's own contexts; the first is its default window. */
  contexts?(): Array<{ pages(): PwPage[]; newPage?(): Promise<PwPage> }>;
  /** Tells when the browser goes away (a remote restart, the person closing Chrome). */
  on?(event: "disconnected", handler: () => void): void;
  isConnected?(): boolean;
  close(): Promise<void>;
}
export interface PwModule {
  chromium: {
    launch(options: Record<string, unknown>): Promise<PwBrowser>;
    connectOverCDP(endpoint: string): Promise<PwBrowser>;
  };
}

/** Loads Playwright if it is there. Non-literal specifier: nothing resolves or installs it. */
export async function loadPlaywright(): Promise<PwModule> {
  const specifier = "playwright-core";
  const mod = (await import(specifier).catch(() => undefined)) as PwModule | undefined;
  if (mod === undefined || mod.chromium === undefined) throw new Error(INSTALL_HINT);
  return mod;
}

/** Starts the person's visible browser; the window is theirs to sign in with. */
export async function launchBrowser(pw: PwModule): Promise<PwBrowser> {
  const executable = process.env["PONTIX_LOGIN_BROWSER"];
  return await pw.chromium
    .launch(
      executable === undefined || executable === ""
        ? { headless: false, channel: "chrome" }
        : { headless: false, executablePath: executable },
    )
    .catch((error: unknown) => {
      // Playwright is installed (we loaded it); the browser itself would not
      // start. That is a different problem from a missing library, so the real
      // cause is kept rather than replaced with the install hint.
      const cause = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not start a browser. Install Google Chrome, or set PONTIX_LOGIN_BROWSER to a Chromium or ` +
          `Chrome executable. (${cause})`,
      );
    });
}

/**
 * The address to hand to Playwright for a remote browser.
 *
 * Chromium answers DevTools HTTP requests only when the Host header is an IP
 * address or `localhost`, so a compose service name such as `browser` is
 * refused. Resolving the name here makes the Host header an IP and keeps the
 * configured value a readable service name. Only the host is replaced: scheme,
 * port and path are the operator's.
 */
export async function resolveCdpEndpoint(
  raw: string,
  resolve: (host: string) => Promise<{ address: string; family: number }> = (host) => lookup(host),
): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${CDP_URL} is not a valid URL. Expected something like http://browser:9223.`);
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
    throw new Error(`${CDP_URL} must start with http://, https://, ws:// or wss://.`);
  }
  // `hostname` keeps the brackets of an IPv6 literal.
  const bare = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0 || bare === "localhost") return raw;
  const found = await resolve(bare);
  url.hostname = found.family === 6 ? `[${found.address}]` : found.address;
  return url.toString().replace(/\/$/, "");
}

/**
 * Connects to the browser already running at `PONTIX_LOGIN_CDP_URL`. The error
 * names the origin only: the configured value may carry credentials.
 */
export async function connectRemoteBrowser(pw: PwModule, configured: string): Promise<PwBrowser> {
  let origin: string;
  try {
    origin = new URL(configured).origin;
  } catch {
    throw new Error(`${CDP_URL} is not a valid URL. Expected something like http://browser:9223.`);
  }
  try {
    return await pw.chromium.connectOverCDP(await resolveCdpEndpoint(configured));
  } catch (error) {
    const cause = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new Error(
      `Could not reach the sign-in browser at ${origin}. Is the browser service running and on the same network? (${cause})`,
    );
  }
}

/** The fixed function every `page.fetch` runs inside the page. Host-owned: an adapter never supplies script. */
interface PageFetchArgs {
  /** A same-origin path, or an absolute URL on another declared origin (see `cors`). */
  readonly target: string;
  /** Whether `target` is an absolute URL on another origin: a CORS request sent without credentials. */
  readonly cors: boolean;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
  readonly responseType: "text" | "base64";
  /** The most bytes of a body that are read; a bigger one comes back as `tooLarge`. */
  readonly maxBytes: number;
}
interface PageFetchResult {
  readonly status: number;
  readonly contentType: string | null;
  readonly text: string;
  readonly base64?: string;
  readonly tooLarge?: boolean;
}
const pageFetch = async (args: PageFetchArgs): Promise<PageFetchResult> => {
  const response = await fetch(args.target, {
    method: args.method,
    headers: args.headers,
    ...(args.body === undefined ? {} : { body: args.body }),
    // A same-origin path carries the page's cookies. Another declared origin is
    // asked with `cors` and no credentials: its API does not need the cookies
    // (a token in `authorization` is what signs it), and not sending them is the
    // conservative choice. A site's own SPA calls its API this way too, so the
    // API's CORS rules already allow it.
    ...(args.cors ? { mode: "cors" as const, credentials: "omit" as const } : { credentials: "same-origin" as const }),
  });
  const contentType = response.headers.get("content-type");
  const refused = { status: response.status, contentType, text: "", tooLarge: true };
  // Refused before a byte is read when the site says how big the body is.
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > args.maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return refused;
  }
  const reader = response.body?.getReader();
  let bytes: Uint8Array;
  if (reader === undefined) {
    // No stream to count on (it has none to offer): the whole body is read, then measured.
    if (args.responseType === "text") {
      const text = await response.text();
      return new TextEncoder().encode(text).byteLength > args.maxBytes ? refused : { status: response.status, contentType, text };
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > args.maxBytes) return refused;
    bytes = new Uint8Array(buffer);
  } else {
    // A running count, so a body with no (or a false) content-length stops at the cap
    // instead of being copied whole into the page's memory and then through evaluate.
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > args.maxBytes) {
        await reader.cancel().catch(() => undefined);
        return refused;
      }
      chunks.push(value);
    }
    bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
  }
  if (args.responseType === "text") return { status: response.status, contentType, text: new TextDecoder().decode(bytes) };
  // `String.fromCharCode(...view)` overflows the argument limit on a large array, so it goes in slices of this many bytes.
  const SLICE = 0x8000;
  let binary = "";
  for (let at = 0; at < bytes.length; at += SLICE) binary += String.fromCharCode(...bytes.subarray(at, at + SLICE));
  return { status: response.status, contentType, text: "", base64: btoa(binary) };
};

/**
 * The most a `page.fetch` body may be, in bytes, for text and base64 alike. It is
 * enforced inside the page, before the body is copied back: from `content-length`
 * when the site sends one, and by a running byte count while the body streams,
 * which stops reading at the cap. A connector's calls return JSON, HTML or an
 * invoice PDF; 20 MiB is far above those.
 */
export const BROWSER_FETCH_MAX_BYTES = 20 * 1024 * 1024;

/** The fixed function that reads exactly one storage key of the page; nothing the adapter supplied. */
const pageReadStorage = (args: { readonly storage: "localStorage" | "sessionStorage"; readonly key: string }): string | null => {
  try {
    // No DOM lib here, and `globalThis` is the page's window once this runs in it.
    return (globalThis as unknown as Record<string, { getItem(key: string): string | null }>)[args.storage]!.getItem(args.key);
  } catch {
    // Storage can throw (disabled, sandboxed): the same as a value that is not there.
    return null;
  }
};

/** How long to wait for a site to renew its token after a reload, and how often to look. */
export const TOKEN_RENEW_TIMEOUT_MS = 15_000;
export const TOKEN_RENEW_POLL_MS = 250;
/**
 * How long to wait when the site holds no token at all. An expired token is one
 * the site may still renew; no token at all means nobody signed in, and a page
 * that has loaded and reloaded writes its storage within moments or never. Waiting
 * the full renewal time there only made a signed-out test slow.
 */
export const TOKEN_ABSENT_TIMEOUT_MS = 4_000;
/** After a sign-in is found missing, how long later calls on the same page fail at once instead of reloading and waiting again. */
export const SIGNED_OUT_MEMORY_MS = 60_000;
/** After a 401 on a token that is still valid and unchanged, how long to give the site to replace it before retrying with the same one. */
export const TOKEN_SETTLE_MS = 2_000;

/** What `BrowserPool.fetchBytes` hands back: the body as bytes, or `tooLarge` when it passed the limit. */
export interface BrowserBytesResult {
  readonly status: number;
  readonly contentType: string | null;
  readonly bytes: Uint8Array;
  readonly tooLarge: boolean;
}

/**
 * What the browser's default context is kept under. NUL cannot occur in an
 * adapter id, so it never collides with a connector's own key; every connector
 * with a `humanCheck` shares this one window, which is the point.
 */
const DEFAULT_CONTEXT_KEY = "\u0000default";

/** What `BrowserPool.host` may be asked for beyond the origins. */
export interface BrowserHostOptions {
  /**
   * Open this connector's pages in the browser's default context, the one the
   * desktop viewer shows and every CDP connection sees, instead of a context of
   * its own. For a connector with a `humanCheck`: the owner passes the check in
   * that window, and the cookie it sets must be there for the connector's pages.
   * Needs a browser reached over CDP; a Chrome started locally is refused.
   */
  readonly sharedContext?: boolean;
  /**
   * The connector's `browserAuth`: the runtime signs `page.fetch` calls to its
   * declared hosts with the token the site keeps in the page's storage.
   */
  readonly auth?: BrowserAuthSpec;
  /**
   * Leave a page open when the owner turned out to be signed out on it, instead
   * of closing it. For the connection test, which is followed by opening the
   * site's sign-in page for the owner: that page is then focused, not loaded a
   * second time. Off for a running server, where an open page per failed call
   * would be a leak. Needs `auth`; a page on a different site than the declared
   * origins, or one the owner already has open, is closed as usual.
   */
  readonly keepSignedOutPage?: boolean;
}

/**
 * What a context is kept under: the adapter, and for a named account also the
 * account, so two accounts of one connector never share cookies or a session.
 * NUL cannot occur in an adapter id or an account name.
 *
 * Not the whole story: a connector with a `humanCheck` shares the default
 * context whatever the account (see `host`), which is safe only because such a
 * connector has no credentials, so it has no accounts to keep apart.
 */
function contextKey(adapterId: string, account: string | undefined): string {
  return account === undefined ? adapterId : `${adapterId}\u0000${account}`;
}

/** The fixed function `fetchBytes` runs inside the page: a same-origin GET, returned as base64. No caller script. */
const pageFetchBytes = async (args: {
  readonly path: string;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}): Promise<{ status: number; contentType: string | null; base64: string; tooLarge: boolean }> => {
  // The page's own deadline: a challenge that never answers must not hold the page open.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.timeoutMs);
  try {
    const response = await fetch(args.path, { credentials: "same-origin", signal: controller.signal });
    const contentType = response.headers.get("content-type");
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > args.maxBytes) return { status: response.status, contentType, base64: "", tooLarge: true };
    const view = new Uint8Array(buffer);
    // `String.fromCharCode(...view)` overflows the argument limit on a large array, so it goes in slices of this many bytes.
    const SLICE = 0x8000;
    let binary = "";
    for (let at = 0; at < view.length; at += SLICE) binary += String.fromCharCode(...view.subarray(at, at + SLICE));
    return { status: response.status, contentType, base64: btoa(binary), tooLarge: false };
  } finally {
    clearTimeout(timer);
  }
};

/** How long the in-page fetch of `fetchBytes` may take before it is aborted. */
const FETCH_BYTES_TIMEOUT_MS = 15_000;

/**
 * One real browser for a runtime, and a context of it per adapter account.
 *
 * Nothing starts until an adapter opens a page: the browser is connected or
 * launched on the first `open` and kept, and each adapter's pages live in one
 * context that is kept as long as the pool is, so the cookies a site sets in
 * one call are there in the next. One adapter never sees another's context, except that connectors with a `humanCheck` (no credentials, no accounts) share the browser's default context.
 * The remote browser is somebody else's process, so `close` only ends this
 * connection and discards the contexts opened here.
 */
export class BrowserPool {
  readonly #env: NodeJS.ProcessEnv;
  readonly #load: () => Promise<PwModule>;
  #module: Promise<PwModule> | undefined;
  #browser: Promise<PwBrowser> | undefined;
  /** The browser behind `#browser` once it is up, so a late disconnect of an older one is ignored. */
  #live: PwBrowser | undefined;
  readonly #contexts = new Map<string, Promise<PwContext>>();
  #closed = false;

  constructor(env: NodeJS.ProcessEnv = process.env, load: () => Promise<PwModule> = loadPlaywright) {
    this.#env = env;
    this.#load = load;
  }

  /**
   * Whether there is a browser to offer: one configured over CDP, or Playwright
   * present to start a local Chrome. Whether the browser then answers is found
   * out on the first `open`.
   */
  async available(): Promise<boolean> {
    if (this.#closed) return false;
    if ((this.#env[CDP_URL] ?? "").trim() !== "") return true;
    return await this.#playwright().then(
      () => true,
      () => false,
    );
  }

  /** The browser an adapter declared `origins` for, as the adapter sees it. */
  host(adapterId: string, origins: readonly string[], account?: string, options: BrowserHostOptions = {}): BrowserHost {
    validateBrowserOrigins(origins);
    // A connector with a `browserAuth` reads the sign-in the owner made in the
    // Pontix browser window, so it must open its pages in that same default
    // context: a context of its own would hold no storage and never be signed in.
    const shared = options.sharedContext === true || options.auth !== undefined;
    // `account` is ignored for a shared context on purpose. A connector with a
    // `humanCheck` or a `browserAuth` is shared, and `validateHumanCheck` and
    // `validateBrowserAuth` refuse one that has credentials or a `browserLogin`,
    // so it never has two accounts to keep apart: its one default context is
    // the owner's own window.
    const key = shared ? DEFAULT_CONTEXT_KEY : contextKey(adapterId, account);
    const auth = options.auth;
    if (auth !== undefined) validateBrowserAuth(auth, origins);
    const keep = options.keepSignedOutPage === true && auth !== undefined;
    return { open: (url) => this.#openReal(adapterId, origins, url, key, shared, auth, keep) };
  }

  /**
   * For the host's own use, never an adapter's: the bytes of one same-origin
   * path, read by a fixed function inside a page of `pageUrl` (so the site's
   * own cookies and scripts have run). `BrowserPage.fetch` stays text-only;
   * this is how the panel gets a binary file, such as an icon, from a site that
   * refuses a plain request. The page is closed before this returns.
   */
  async fetchBytes(
    adapterId: string,
    origins: readonly string[],
    pageUrl: string,
    path: string,
    maxBytes: number,
    timeoutMs: number = FETCH_BYTES_TIMEOUT_MS,
  ): Promise<BrowserBytesResult> {
    validateBrowserOrigins(origins);
    const page = await this.#openReal(adapterId, origins, pageUrl);
    try {
      return await page.fetchBytes(path, maxBytes, timeoutMs);
    } finally {
      await page.close();
    }
  }

  async #openReal(
    adapterId: string,
    origins: readonly string[],
    url: string,
    key: string = adapterId,
    shared = false,
    auth?: BrowserAuthSpec,
    keepSignedOut = false,
  ): Promise<RealBrowserPage> {
    if (!isAllowedBrowserOrigin(origins, url)) {
      throw new PontixError("invalid_input", `${adapterId} did not declare the origin of ${safeOrigin(url)} in browserOrigins.`);
    }
    const context = await this.#context(key, shared);
    let discard = false;
    // A connection test works on the sign-in page the owner (or an earlier test) already has open, as it
    // is: nothing is loaded, reloaded, focused or closed on it, since the owner may be halfway through
    // the form. Only when there is none is a page opened here.
    if (keepSignedOut && auth !== undefined && safeOrigin(url) === new URL(auth.origin).origin) {
      const windowPages = () => context.pages?.() ?? [];
      const existing = windowPages().find((candidate) => candidate.isClosed?.() !== true && safeOrigin(candidate.url?.() ?? "") === new URL(auth.origin).origin);
      if (existing !== undefined) {
        const temporary = () => this.#openReal(adapterId, origins, url, key, shared, auth, false);
        return new RealBrowserPage(existing, origins, auth, windowPages, temporary);
      }
      // The owner's tab is on the site's sign-in host (an OAuth page): a sign-in may be in progress, or
      // it is a leftover while the owner is signed in. The session is read on a page of our own that is
      // always closed afterwards, signed out or not, so the owner's tab is never touched and no second
      // tab stays behind.
      const signInOrigins = (auth.signInOrigins ?? []).map((entry) => new URL(entry).origin);
      discard = signInOrigins.length > 0 && windowPages().some((candidate) => candidate.isClosed?.() !== true && signInOrigins.includes(safeOrigin(candidate.url?.() ?? "")));
    }
    let page: PwPage;
    try {
      page = await context.newPage();
    } catch (error) {
      // A context of a browser that is gone cannot open a page: forget it so
      // the next call starts fresh, and say so in the documented way.
      await this.#evict(key, context);
      const cause = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new PontixError("upstream_unavailable", `The browser could not open a page for ${safeOrigin(url)}. (${cause})`);
    }
    try {
      await page.goto(url, { waitUntil: "load" });
    } catch (error) {
      await page.close?.().catch(() => undefined);
      const cause = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new PontixError("upstream_unavailable", `The browser could not load ${safeOrigin(url)}. (${cause})`);
    }
    return new RealBrowserPage(page, origins, auth, keepSignedOut ? () => context.pages?.() ?? [] : undefined, undefined, discard);
  }

  /** Disconnects, or closes a browser started here. Idempotent; the pool offers nothing afterwards. */
  async close(): Promise<void> {
    this.#closed = true;
    const browser = this.#browser;
    const contexts = [...this.#contexts.values()];
    this.#browser = undefined;
    this.#contexts.clear();
    for (const context of contexts) await (await context.catch(() => undefined))?.close().catch(() => undefined);
    await (await browser?.catch(() => undefined))?.close().catch(() => undefined);
  }

  /** Loaded once and kept, a failed load included: a missing Playwright is not looked for again while the pool lives. */
  #playwright(): Promise<PwModule> {
    this.#module ??= this.#load();
    return this.#module;
  }

  #context(key: string, shared = false): Promise<PwContext> {
    if (this.#closed) return Promise.reject(new PontixError("not_supported", "The browser is shut down."));
    // Refused before anything starts: a local Chrome would open its own window,
    // not the one the owner passes the check in.
    if (shared && (this.#env[CDP_URL] ?? "").trim() === "") {
      return Promise.reject(
        new PontixError(
          "not_supported",
          `This connector needs the owner to sign in or pass a check in the Pontix browser window, which takes the browser service (${CDP_URL}); a locally started Chrome cannot do it.`,
        ),
      );
    }
    let context = this.#contexts.get(key);
    if (context === undefined) {
      context = this.#openContext(key, shared);
      this.#contexts.set(key, context);
      // A failed context open is not kept: the next call tries again (a failed
      // Playwright load is, see `#playwright`).
      context.catch(() => this.#contexts.delete(key));
    }
    return context;
  }

  /** Drops one context (an adapter's, or one of its accounts'), and the browser too when it is no longer connected. */
  async #evict(key: string, context: PwContext): Promise<void> {
    const cached = this.#contexts.get(key);
    if (cached !== undefined && (await cached.catch(() => undefined)) === context) this.#contexts.delete(key);
    await context.close().catch(() => undefined);
    const live = this.#live;
    if (live !== undefined && live.isConnected?.() === false) this.#drop(live);
  }

  /** Forgets a browser that is gone, and every context it held. */
  #drop(browser: PwBrowser): void {
    if (this.#live !== browser) return;
    this.#live = undefined;
    this.#browser = undefined;
    this.#contexts.clear();
  }

  async #openContext(key: string, shared = false): Promise<PwContext> {
    let started: PwBrowser | undefined;
    try {
      const pending = (this.#browser ??= this.#start());
      try {
        started = await pending;
      } catch (error) {
        // A start that failed is never kept, shared contexts or not: those
        // belong to adapters still waiting on this same start.
        if (this.#browser === pending) this.#browser = undefined;
        throw error;
      }
      if (shared) return defaultContextOf(started);
      // `viewport: null` so a viewer window of any size shows the real page.
      return await started.newContext({ viewport: null });
    } catch (error) {
      // A browser that did start but could not open a context is dropped and
      // closed, or it would be left running with nothing holding it. Not while
      // another adapter's context lives on it: one adapter's failure must not
      // take the others down, so then only the error is passed on.
      const shared = [...this.#contexts.keys()].some((id) => id !== key);
      if (!shared) {
        if (started === undefined || this.#live === started) this.#browser = undefined;
        if (started !== undefined) this.#drop(started);
        await started?.close().catch(() => undefined);
      }
      if (error instanceof PontixError) throw error;
      throw new PontixError("not_supported", error instanceof Error ? error.message : String(error));
    }
  }

  async #start(): Promise<PwBrowser> {
    const pw = await this.#playwright();
    const configured = (this.#env[CDP_URL] ?? "").trim();
    const browser = configured === "" ? await launchBrowser(pw) : await connectRemoteBrowser(pw, configured);
    this.#live = browser;
    browser.on?.("disconnected", () => this.#drop(browser));
    return browser;
  }
}

/**
 * The browser's own default context as a pool context: pages open in it, and
 * `close` does nothing, because the context is the owner's window and the
 * browser's, not the pool's. Only the pages the pool opened are ever closed.
 */
function defaultContextOf(browser: PwBrowser): PwContext {
  const first = browser.contexts?.()[0];
  if (first?.newPage === undefined) {
    throw new PontixError("not_supported", "The browser has no default context to open the human-check pages in.");
  }
  const open = first.newPage.bind(first);
  return { newPage: open, pages: () => first.pages(), close: async () => undefined };
}

/** How long to wait for a page that navigated under a fetch to finish loading. */
const NAVIGATION_SETTLE_MS = 10_000;

/** Playwright's error when a navigation destroys the context an evaluate ran in. */
function isNavigationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Execution context was destroyed");
}

class RealBrowserPage implements BrowserPage {
  readonly #page: PwPage;
  readonly #origins: readonly string[];
  readonly #auth: BrowserAuthSpec | undefined;
  /** The renewal in flight, shared by every fetch of this page that needs one. */
  #renewal: Promise<BrowserToken> | undefined;
  /** How many renewals have finished, and the token the last one found: a fetch that was refused by an older token retries with it instead of reloading again. */
  #renewals = 0;
  #renewed: BrowserToken | undefined;
  /** Until when a sign-in that was found missing is not looked for again (epoch ms). */
  #signedOutUntil = 0;

  /** Lists the pages of the window this page is in. Present only for a page opened by a connection test, which keeps a signed-out page open and waits less for a missing token. */
  readonly #windowPages: (() => PwPage[]) | undefined;

  /**
   * Set when the page is the owner's own, lent for a read: never reloaded,
   * navigated or closed. It opens a temporary page of the host's own, for the one
   * thing a borrowed page cannot do, renewing an expired token (that takes a reload).
   */
  readonly #openTemporary: (() => Promise<RealBrowserPage>) | undefined;
  /** The one temporary page, held as a promise so fetches that start together share it rather than each opening one. */
  #temporary: Promise<RealBrowserPage> | undefined;

  /** Set for a page that only reads the session while the owner's tab is on a sign-in host: it is closed at the end, signed out or not. */
  readonly #discard: boolean;

  constructor(
    page: PwPage,
    origins: readonly string[],
    auth?: BrowserAuthSpec,
    windowPages?: () => PwPage[],
    openTemporary?: () => Promise<RealBrowserPage>,
    discard = false,
  ) {
    this.#discard = discard;
    this.#openTemporary = openTemporary;
    this.#page = page;
    this.#origins = origins;
    this.#auth = auth;
    this.#windowPages = windowPages;
  }

  /** The page's URL after it loaded, redirects followed. */
  get url(): string {
    return this.#page.url?.() ?? "";
  }

  async fetch(target: string, init: BrowserFetchInit = {}): Promise<BrowserFetchResult> {
    const kind = resolveBrowserFetchTarget(this.#origins, target);
    if (kind === undefined) {
      throw new PontixError(
        "invalid_input",
        "A page fetch target must be a path starting with a single /, or an absolute https URL on a declared origin.",
      );
    }
    const method = init.method ?? "GET";
    if (method !== "GET" && method !== "POST") {
      throw new PontixError("invalid_input", "A page fetch method must be GET or POST.");
    }
    if (method === "GET" && init.body !== undefined) {
      throw new PontixError("invalid_input", "A GET page fetch cannot carry a body.");
    }
    const headers = init.headers ?? {};
    for (const [name, value] of Object.entries(headers)) {
      if (typeof value !== "string") throw new PontixError("invalid_input", `The header ${name} must be a string.`);
    }
    // A redirect or a script may have moved the page off its origin since it
    // loaded; a relative path would then reach somebody else's site.
    const current = this.#page.url?.() ?? "";
    if (!isAllowedBrowserOrigin(this.#origins, current)) {
      throw new PontixError("upstream_unavailable", `The page moved to ${safeOrigin(current)}, which is not a declared origin.`);
    }
    if (this.#page.evaluate === undefined) throw new PontixError("not_supported", "This browser cannot run a page fetch.");
    const responseType = init.responseType ?? "text";
    if (responseType !== "text" && responseType !== "base64") {
      throw new PontixError("invalid_input", 'A page fetch responseType must be "text" or "base64".');
    }
    const args: PageFetchArgs = {
      target,
      cors: kind === "absolute",
      method,
      headers: { ...headers },
      body: init.body,
      responseType,
      maxBytes: BROWSER_FETCH_MAX_BYTES,
    };
    const auth = this.#auth;
    const signed = auth !== undefined && this.#signs(auth, target, kind, current);
    return signed ? await this.#fetchSigned(auth, args) : await this.#run(args);
  }

  /** Runs the fixed in-page fetch. Only a GET is retried on a navigation: a POST may already have reached the site, and sending it twice is not this host's call to make. */
  async #run(args: PageFetchArgs): Promise<BrowserFetchResult> {
    const result = await this.#evaluate(pageFetch, args, args.method === "GET");
    // The in-page cap runs in the site's realm, where page script can patch what it relies on, so the
    // size is checked again here on what actually came back (base64 is decoded size, padding included).
    const returned = result.base64 === undefined ? Buffer.byteLength(result.text) : Buffer.byteLength(result.base64, "base64");
    if (result.tooLarge === true || returned > BROWSER_FETCH_MAX_BYTES) {
      throw new PontixError("upstream_changed", `The response was larger than ${BROWSER_FETCH_MAX_BYTES} bytes, which a page fetch does not return.`);
    }
    return {
      status: result.status,
      contentType: result.contentType,
      text: result.text,
      ...(result.base64 === undefined ? {} : { base64: result.base64 }),
    };
  }

  /**
   * Whether this fetch gets the declared token: the page is on the declared
   * `origin` and the request goes to one of `hosts` (a path goes to the page's
   * own origin). Anything else is sent as the adapter asked.
   */
  #signs(auth: BrowserAuthSpec, target: string, kind: "path" | "absolute", current: string): boolean {
    if (new URL(current).origin !== new URL(auth.origin).origin) return false;
    const destination = kind === "path" ? new URL(current).origin : new URL(target).origin;
    return auth.hosts.some((host) => new URL(host).origin === destination);
  }

  async #readToken(auth: BrowserAuthSpec): Promise<BrowserToken | undefined> {
    const raw = await this.#evaluate(pageReadStorage, { storage: auth.storage, key: auth.key });
    return extractBrowserToken(raw, auth);
  }

  /**
   * Runs `args` with the page's token. A token that has expired or is missing is
   * renewed first, and a 401 renews it once and tries again (a 401 means the
   * request was refused, so sending it again is safe for any method). Renewal is
   * shared: fetches of this page that need it at the same time wait for one
   * reload, and a fetch that was refused by a token an earlier renewal already
   * replaced retries with the new one without reloading. The token goes only
   * into the request header: no result, error message or log carries it.
   */
  async #fetchSigned(auth: BrowserAuthSpec, args: PageFetchArgs): Promise<BrowserFetchResult> {
    if (this.#openTemporary !== undefined) {
      const lent = await this.#readToken(auth);
      // No token: sign-in is in progress on the owner's tab, which is the answer. An expired one is
      // renewed by a reload, so that happens on a page of the host's own, never on the owner's tab.
      if (lent === undefined) throw signedOut(auth);
      if (lent.expiresAtMs !== undefined && lent.expiresAtMs <= Date.now()) {
        this.#temporary ??= this.#openTemporary();
        const temporary = await this.#temporary;
        return await temporary.fetch(args.target, {
          method: args.method as "GET" | "POST",
          headers: args.headers,
          ...(args.body === undefined ? {} : { body: args.body }),
          responseType: args.responseType,
        });
      }
    }
    // A renewal that is already running is waited for, so this fetch signs with the fresh token.
    if (this.#renewal !== undefined) await this.#renewal;
    let token = await this.#readToken(auth);
    let renewed = false;
    if (token === undefined || (token.expiresAtMs !== undefined && token.expiresAtMs <= Date.now())) {
      token = await this.#renewToken(auth, token);
      renewed = true;
    } else {
      // A usable token is there, so an earlier "signed out" no longer holds.
      this.#signedOutUntil = 0;
    }
    const generation = this.#renewals;
    let result = await this.#runWith(auth, args, token);
    if (result.status === 401 && !renewed) {
      token = this.#renewals !== generation && this.#renewed !== undefined ? this.#renewed : await this.#renewToken(auth, token);
      result = await this.#runWith(auth, args, token);
    }
    return result;
  }

  async #runWith(auth: BrowserAuthSpec, args: PageFetchArgs, token: BrowserToken): Promise<BrowserFetchResult> {
    // The declared header replaces whatever the adapter passed under that name.
    const headers = Object.fromEntries(Object.entries(args.headers).filter(([name]) => name.toLowerCase() !== "authorization"));
    headers["authorization"] = browserAuthHeaderValue(auth, token.value);
    try {
      return await this.#run({ ...args, headers });
    } catch (error) {
      // The browser's own error text may echo the header it was given: scrub the
      // token from the message of any error, and from what it was caused by.
      if (!(error instanceof Error)) throw error;
      const clean = scrub(error.message, token.value);
      const cause = error.cause instanceof Error ? new Error(scrub(error.cause.message, token.value)) : undefined;
      if (error instanceof PontixError) {
        throw new PontixError(error.code, clean, {
          ...(error.adapterId === undefined ? {} : { adapterId: error.adapterId }),
          ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
          ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
          ...(error.upstreamBody === undefined ? {} : { upstreamBody: scrub(error.upstreamBody, token.value) }),
          ...(cause === undefined ? {} : { cause }),
        });
      }
      throw new Error(clean, cause === undefined ? undefined : { cause });
    }
  }

  /** One renewal at a time per page; see `#doRenew`. A sign-in found missing is remembered for `SIGNED_OUT_MEMORY_MS`. */
  #renewToken(auth: BrowserAuthSpec, previous: BrowserToken | undefined): Promise<BrowserToken> {
    if (this.#renewal !== undefined) return this.#renewal;
    if (Date.now() < this.#signedOutUntil) return Promise.reject(signedOut(auth));
    const renewal = this.#doRenew(auth, previous).then(
      (token) => {
        this.#renewals += 1;
        this.#renewed = token;
        this.#signedOutUntil = 0;
        return token;
      },
      (error: unknown) => {
        if (error instanceof PontixError && error.code === "auth_required") this.#signedOutUntil = Date.now() + SIGNED_OUT_MEMORY_MS;
        throw error;
      },
    );
    this.#renewal = renewal;
    // Cleared whether it settled well or not; the callers hold the promise themselves.
    const clear = () => {
      if (this.#renewal === renewal) this.#renewal = undefined;
    };
    renewal.then(clear, clear);
    return renewal;
  }

  /**
   * Reloads the page so the site renews its own token (its script and cookies do
   * it, as for a person), then reads the declared storage key. Storage is read
   * only while the page is exactly on the declared `origin`, the one origin
   * whose storage holds the token; while it is elsewhere (a silent renewal can
   * pass through a sign-in hop and come back) it is polled without reading, and
   * only the deadline ends that. A token that is not expired is used at once when
   * it differs from `previous`. One that is unchanged (a 401 on a token that is
   * still valid) gets `TOKEN_SETTLE_MS` for the site to replace it, then is used
   * as it is. A token that is missing or expired is waited for until
   * `TOKEN_RENEW_TIMEOUT_MS`. With nothing usable then, the owner is signed out:
   * `auth_required`.
   */
  async #doRenew(auth: BrowserAuthSpec, previous: BrowserToken | undefined): Promise<BrowserToken> {
    const page = this.#page;
    if (this.#openTemporary !== undefined) {
      // Nothing to renew on somebody else's tab: a usable token is read as it is, otherwise the owner is signed out, at once.
      const token = safeOrigin(page.url?.() ?? "") === new URL(auth.origin).origin ? await this.#readToken(auth) : undefined;
      if (token !== undefined && (token.expiresAtMs === undefined || token.expiresAtMs > Date.now())) return token;
      throw signedOut(auth);
    }
    if (page.reload !== undefined) await page.reload({ waitUntil: "load" }).catch(() => undefined);
    else await page.goto(this.url, { waitUntil: "load" }).catch(() => undefined);
    // Only a connection test (a host built with `keepSignedOutPage`) gives up early on a missing token:
    // a running server keeps the full window, since a site may write its token late and a wrong
    // "signed out" is remembered for SIGNED_OUT_MEMORY_MS.
    const checking = this.#windowPages !== undefined;
    const deadline = Date.now() + (checking && previous === undefined ? TOKEN_ABSENT_TIMEOUT_MS : TOKEN_RENEW_TIMEOUT_MS);
    const authOrigin = new URL(auth.origin).origin;
    let settleUntil: number | undefined;
    for (;;) {
      if (safeOrigin(this.#page.url?.() ?? "") === authOrigin) {
        const token = await this.#readToken(auth);
        if (token !== undefined && (token.expiresAtMs === undefined || token.expiresAtMs > Date.now())) {
          const unchanged =
            previous !== undefined &&
            token.value === previous.value &&
            (token.expiresAtMs === undefined || previous.expiresAtMs === undefined || token.expiresAtMs <= previous.expiresAtMs);
          if (!unchanged) return token;
          settleUntil ??= Date.now() + TOKEN_SETTLE_MS;
          if (Date.now() >= settleUntil) return token;
        }
      }
      if (Date.now() >= deadline) throw signedOut(auth);
      await new Promise((resolve) => setTimeout(resolve, TOKEN_RENEW_POLL_MS));
    }
  }

  /**
   * Runs `fn` in the page. A single-page app may navigate right after load,
   * destroying the execution context under the call: for that error only, wait
   * for the page to settle, check it is still on a declared origin, and try
   * once more, when `retry` allows it. Any other error, or a second failure, is not retried.
   */
  async #evaluate<A, R>(fn: (arg: A) => R | Promise<R>, arg: A, retry = true): Promise<R> {
    const page = this.#page;
    if (page.evaluate === undefined) throw new PontixError("not_supported", "This browser cannot run a page fetch.");
    try {
      return await page.evaluate(fn, arg);
    } catch (error) {
      if (!retry || !isNavigationError(error)) throw error;
    }
    await this.#page.waitForLoadState?.("load", { timeout: NAVIGATION_SETTLE_MS }).catch(() => undefined);
    const current = this.#page.url?.() ?? "";
    if (!isAllowedBrowserOrigin(this.#origins, current)) {
      throw new PontixError("upstream_unavailable", `The page moved to ${safeOrigin(current)}, which is not a declared origin.`);
    }
    try {
      return await page.evaluate(fn, arg);
    } catch (error) {
      if (!isNavigationError(error)) throw error;
      throw new PontixError("upstream_unavailable", "The page kept navigating, so the request could not run.");
    }
  }

  /** Host-internal, not on `BrowserPage`: the bytes of a same-origin GET. */
  async fetchBytes(path: string, maxBytes: number, timeoutMs: number): Promise<BrowserBytesResult> {
    if (!isSameOriginPath(path)) {
      throw new PontixError("invalid_input", "A page fetch path must start with a single / (same origin only).");
    }
    const current = this.#page.url?.() ?? "";
    if (!isAllowedBrowserOrigin(this.#origins, current)) {
      throw new PontixError("upstream_unavailable", `The page moved to ${safeOrigin(current)}, which is not a declared origin.`);
    }
    if (this.#page.evaluate === undefined) throw new PontixError("not_supported", "This browser cannot run a page fetch.");
    const result = await this.#evaluate(pageFetchBytes, { path, maxBytes, timeoutMs });
    return {
      status: result.status,
      contentType: result.contentType,
      bytes: new Uint8Array(Buffer.from(result.base64, "base64")),
      tooLarge: result.tooLarge,
    };
  }

  async close(): Promise<void> {
    if (this.#openTemporary !== undefined) {
      // The owner's tab stays; the temporary page, passed or failed, goes: a tab on the origin already exists.
      if (this.#temporary !== undefined) await this.#temporary.then((page) => page.close(), () => undefined);
      return;
    }
    if (this.#keepSignedOutPage()) return;
    await this.#page.close?.().catch(() => undefined);
  }

  /**
   * Whether this page stays open: only when asked to, the owner is signed out
   * on it, and it still sits on the declared sign-in origin with no other page
   * of the owner's on that origin (a second one would only pile up tabs; the
   * existing one is what gets focused).
   */
  #keepSignedOutPage(): boolean {
    const pages = this.#windowPages;
    const auth = this.#auth;
    if (this.#discard || pages === undefined || auth === undefined || Date.now() >= this.#signedOutUntil) return false;
    const origin = new URL(auth.origin).origin;
    if (safeOrigin(this.url) !== origin) return false;
    const other = pages().some((page) => page !== this.#page && page.isClosed?.() !== true && safeOrigin(page.url?.() ?? "") === origin);
    return !other;
  }
}

/** The error for a site the owner is not signed in to; it names the origin only. */
function signedOut(auth: BrowserAuthSpec): PontixError {
  return new PontixError(
    "auth_required",
    `There is no valid sign-in for ${safeOrigin(auth.origin)} in the Pontix browser. Sign in to that site there, then try again.`,
  );
}

/** `text` without any occurrence of `secret`. */
function scrub(text: string, secret: string): string {
  return text.split(secret).join("[token]");
}

/** The origin of a URL for a message, never the whole value: it may carry a token. */
function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "that address";
  }
}
