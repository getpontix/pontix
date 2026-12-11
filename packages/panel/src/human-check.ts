import { randomBytes } from "node:crypto";
import type { HumanCheckSpec } from "@pontix/core";

/**
 * A human check the owner passes by hand, watched from the panel.
 *
 * A connector that declares `humanCheck` runs its pages in the default context
 * of the Pontix browser (the window the viewer shows). When the site shows it a
 * CAPTCHA-style challenge there, the owner ticks the box once, and the site
 * sets a cookie that proves it. This file opens the check's page in that
 * window, waits for the cookie, and tidies up. It never clicks, types or
 * injects anything into the page: it is the owner's hand, not Pontix's.
 */

/** How a check ended. `cancelled` is the owner closing the page, not a failure. */
export type CheckState = "done" | "failed" | "timeout" | "cancelled";

export interface CheckOutcome {
  readonly state: CheckState;
  /** English, for the page to show next to `failed`; the page words the other states itself. */
  readonly message?: string;
}

/** Runs one check to its end. Injected by tests; the default drives the real browser over CDP. */
export type CheckRunner = (spec: HumanCheckSpec, cdpUrl: string, signal: AbortSignal) => Promise<CheckOutcome>;

/** What the page polls for. */
export interface CheckStatus {
  readonly state: "running" | CheckState;
  readonly message?: string;
}

/** What the worker uses of a page, a context and a browser: a fraction of Playwright's. */
export interface CheckPage {
  goto(url: string, options?: { waitUntil?: "domcontentloaded" }): Promise<unknown>;
  close(): Promise<void>;
  isClosed(): boolean;
}
export interface CheckContext {
  newPage(): Promise<CheckPage>;
  pages(): CheckPage[];
  cookies(url: string): Promise<ReadonlyArray<{ readonly name: string; readonly value: string }>>;
}
export interface CheckBrowser {
  contexts(): CheckContext[];
  /** On a browser reached over CDP this only disconnects: the browser is somebody else's process. */
  close(): Promise<void>;
}

export interface CheckWorkerOptions {
  /** Connects to the browser behind `cdpUrl`. Injected by tests; the default is `@pontix/mcp-runtime`'s. */
  readonly connect?: (cdpUrl: string) => Promise<CheckBrowser>;
  readonly pollMs?: number;
  readonly timeoutMs?: number;
}

/** How often the worker looks for the cookie. */
export const CHECK_POLL_MS = 1000;
/** How long the owner has to tick the box. */
export const CHECK_TIMEOUT_MS = 5 * 60_000;

/**
 * Shown on the one page left in a window whose check page we must not close:
 * closing the last window of Chromium quits it, and the viewer would go dark.
 */
const CHECK_OVER_PAGE =
  "data:text/html;charset=utf-8," +
  encodeURIComponent(
    '<!doctype html><title>Pontix</title><body style="font:16px system-ui;margin:3rem;max-width:36rem">' +
      "<h1>The check is done</h1>" +
      "<p>Go back to the Pontix panel. You can leave this tab open.</p></body>",
  );

async function connectOverCdp(cdpUrl: string): Promise<CheckBrowser> {
  const { loadPlaywright, connectRemoteBrowser } = await import("@pontix/mcp-runtime");
  const pw = await loadPlaywright();
  return (await connectRemoteBrowser(pw, cdpUrl)) as unknown as CheckBrowser;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Opens `spec.url` in the browser's default context and waits for the owner to
 * pass the check: the cookie named by `spec.cookie` shows up for that origin
 * with a value it did not have before (a stale cookie from an earlier pass
 * proves nothing, and a pass always issues a fresh one).
 *
 * Only the page opened here is ever touched. The default context is the
 * owner's window: it is never created, closed or cleared. When that page is
 * the window's only one, it is moved to a neutral page rather than closed, so
 * the window stays alive.
 */
export function runHumanCheck(options: CheckWorkerOptions = {}): CheckRunner {
  const connect = options.connect ?? connectOverCdp;
  const pollMs = options.pollMs ?? CHECK_POLL_MS;
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;

  return async (spec, cdpUrl, signal) => {
    let browser: CheckBrowser;
    try {
      browser = await connect(cdpUrl);
    } catch (error) {
      return { state: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    let page: CheckPage | undefined;
    let aloneInWindow = false;
    try {
      const context = browser.contexts()[0];
      if (context === undefined) return { state: "failed", message: "The browser has no default window to show the check in." };
      const before = (await context.cookies(spec.url)).find((cookie) => cookie.name === spec.cookie)?.value;
      aloneInWindow = context.pages().length === 0;
      page = await context.newPage();
      try {
        await page.goto(spec.url, { waitUntil: "domcontentloaded" });
      } catch (error) {
        // A challenge page that is slow to settle is not a failure; one that
        // never opened is. The poll below tells which: a page the owner can
        // see is still worth waiting on, so only a page that is gone fails.
        if (page.isClosed()) return { state: "cancelled" };
        const cause = error instanceof Error ? error.message.split("\n")[0] : String(error);
        return { state: "failed", message: `The browser could not load the check page. (${cause})` };
      }

      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (signal.aborted) return { state: "cancelled" };
        // The owner closed the page: they gave up.
        if (page.isClosed()) {
          page = undefined;
          return { state: "cancelled" };
        }
        const found = (await context.cookies(spec.url)).find((cookie) => cookie.name === spec.cookie);
        if (found !== undefined && found.value !== before) return { state: "done" };
        if (Date.now() >= deadline) return { state: "timeout" };
        await sleep(pollMs);
      }
    } catch (error) {
      return { state: "failed", message: error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error) };
    } finally {
      if (page !== undefined && !page.isClosed()) {
        // Never the window's last page: closing it would quit the browser.
        if (aloneInWindow) await page.goto(CHECK_OVER_PAGE).catch(() => undefined);
        else await page.close().catch(() => undefined);
      }
      await browser.close().catch(() => undefined);
    }
  };
}

interface Session {
  readonly moduleId: string;
  /** The panel session that started it; the only one allowed to read it. */
  readonly owner: string;
  readonly controller: AbortController;
  status: CheckStatus;
}

export interface HumanChecksOptions {
  /** `PONTIX_LOGIN_CDP_URL` as the panel was started with it; absent means no browser to pass a check in. */
  readonly cdpUrl?: string | undefined;
  readonly run?: CheckRunner;
  readonly now?: () => number;
  /** How long a finished session stays readable. */
  readonly retainMs?: number;
}

/**
 * The checks the panel is running, in memory: one per connector at a time, and
 * the moment each connector last passed one, which clears its notice.
 */
export class HumanChecks {
  readonly #cdpUrl: string | undefined;
  readonly #run: CheckRunner;
  readonly #now: () => number;
  readonly #retainMs: number;
  readonly #sessions = new Map<string, Session>();
  readonly #passed = new Map<string, number>();

  constructor(options: HumanChecksOptions = {}) {
    this.#cdpUrl = options.cdpUrl === undefined || options.cdpUrl.trim() === "" ? undefined : options.cdpUrl.trim();
    this.#run = options.run ?? runHumanCheck();
    this.#now = options.now ?? Date.now;
    this.#retainMs = options.retainMs ?? 2 * 60_000;
  }

  /** Whether this panel can pass a check at all: it needs the browser service. */
  get supported(): boolean {
    return this.#cdpUrl !== undefined;
  }

  isRunning(moduleId: string): boolean {
    for (const session of this.#sessions.values()) {
      if (session.moduleId === moduleId && session.status.state === "running") return true;
    }
    return false;
  }

  /** When this connector's check last passed, in this panel's lifetime. */
  passedAt(moduleId: string): number | undefined {
    return this.#passed.get(moduleId);
  }

  start(moduleId: string, spec: HumanCheckSpec, owner: string): { readonly session: string } | { readonly error: "not_supported" | "check_in_progress" } {
    if (this.#cdpUrl === undefined) return { error: "not_supported" };
    if (this.isRunning(moduleId)) return { error: "check_in_progress" };
    const id = randomBytes(16).toString("hex");
    const session: Session = { moduleId, owner, controller: new AbortController(), status: { state: "running" } };
    this.#sessions.set(id, session);
    const cdpUrl = this.#cdpUrl;
    void this.#run(spec, cdpUrl, session.controller.signal)
      .catch((error: unknown): CheckOutcome => ({ state: "failed", message: error instanceof Error ? error.message : String(error) }))
      .then((outcome) => {
        session.status = outcome.message === undefined ? { state: outcome.state } : { state: outcome.state, message: outcome.message };
        if (outcome.state === "done") this.#passed.set(moduleId, this.#now());
        setTimeout(() => this.#sessions.delete(id), this.#retainMs).unref();
      });
    return { session: id };
  }

  /** The state of a session, or undefined when it is unknown, expired or somebody else's. */
  status(id: string, owner: string): CheckStatus | undefined {
    const session = this.#sessions.get(id);
    return session === undefined || session.owner !== owner ? undefined : session.status;
  }

  /** Ends every running check, so none outlives the panel. */
  closeAll(): void {
    for (const session of this.#sessions.values()) session.controller.abort();
  }
}
