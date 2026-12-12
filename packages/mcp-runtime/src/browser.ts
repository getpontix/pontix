import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  PontixError,
  isAllowedBrowserOrigin,
  isSameOriginPath,
  resolveBrowserFetchTarget,
  validateBrowserOrigins,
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
  on(event: "close", handler: () => void): void;
  goto(url: string, options?: { waitUntil?: "load" }): Promise<unknown>;
  url?(): string;
  evaluate?<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  waitForLoadState?(state: "load", options?: { timeout?: number }): Promise<unknown>;
  close?(): Promise<void>;
}
export interface PwContext {
  newPage(): Promise<PwPage>;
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
}
const pageFetch = async (args: PageFetchArgs): Promise<BrowserFetchResult> => {
  const response = await fetch(args.target, {
    method: args.method,
    headers: args.headers,
    ...(args.body === undefined ? {} : { body: args.body }),
    // A same-origin path carries the page's cookies. Another declared origin is
    // asked with `cors` and no credentials: its API does not need the cookies,
    // and not sending them is the conservative choice.
    ...(args.cors ? { mode: "cors" as const, credentials: "omit" as const } : { credentials: "same-origin" as const }),
  });
  return { status: response.status, contentType: response.headers.get("content-type"), text: await response.text() };
};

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
    const shared = options.sharedContext === true;
    // `account` is ignored for a shared context on purpose. Only a connector
    // with a `humanCheck` is shared, and `validateHumanCheck` refuses one that
    // has credentials or a `browserLogin`, so it never has two accounts to keep
    // apart: its one default context is the owner's own window.
    const key = shared ? DEFAULT_CONTEXT_KEY : contextKey(adapterId, account);
    return { open: (url) => this.#openReal(adapterId, origins, url, key, shared) };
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
  ): Promise<RealBrowserPage> {
    if (!isAllowedBrowserOrigin(origins, url)) {
      throw new PontixError("invalid_input", `${adapterId} did not declare the origin of ${safeOrigin(url)} in browserOrigins.`);
    }
    const context = await this.#context(key, shared);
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
    return new RealBrowserPage(page, origins);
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
          `This connector needs a human check passed in the Pontix browser, which takes the browser service (${CDP_URL}); a locally started Chrome cannot do it.`,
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
  return { newPage: open, close: async () => undefined };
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

  constructor(page: PwPage, origins: readonly string[]) {
    this.#page = page;
    this.#origins = origins;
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
    // Only a GET is retried: a POST may already have reached the site when the
    // page navigated, and sending it twice is not this host's call to make.
    return await this.#evaluate(
      pageFetch,
      { target, cors: kind === "absolute", method, headers: { ...headers }, body: init.body },
      method === "GET",
    );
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
    await this.#page.close?.().catch(() => undefined);
  }
}

/** The origin of a URL for a message, never the whole value: it may carry a token. */
function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "that address";
  }
}
