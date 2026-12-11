import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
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
  url(): string;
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
/**
 * How long the owner has to tick the box. Written out as "5 minutes" in
 * `humanCheckTimeout` (web/i18n.ts, en and es) and in README.md: the page is a
 * separate bundle that cannot import this constant, so change them together.
 */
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

/** Thrown inside the worker when the deadline passes or the panel aborts, to unwind to one place. */
class Stop extends Error {
  constructor(readonly state: "timeout" | "cancelled") {
    super(state);
  }
}

/** How long tidying up may take: a browser that stopped answering must not hold the session. */
const CLEANUP_MS = 3000;

const withinCleanup = (work: Promise<unknown>): Promise<unknown> =>
  Promise.race([work.catch(() => undefined), sleep(CLEANUP_MS)]);

/** Tidies a page that finished opening after the check had already ended, by the same last-page rule as the rest. */
const leaveLatePage = (page: CheckPage, aloneInWindow: boolean): Promise<unknown> =>
  withinCleanup(aloneInWindow ? page.goto(CHECK_OVER_PAGE) : page.close());

/**
 * Opens `spec.url` in the browser's default context and waits for the owner to
 * pass the check. It is passed when the cookie named by `spec.cookie` is
 * present for that origin with a value different from the one before the check
 * (a pass issues a fresh one). An unchanged cookie proves nothing: it may be
 * stale while the challenge is still on screen.
 *
 * The 5-minute deadline starts before connecting, and every step before the
 * poll races it and the abort signal, so a browser that never answers ends as
 * a timeout instead of holding the session open.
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Stop("timeout")), timeoutMs);
      onAbort = () => reject(new Stop("cancelled"));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    stopped.catch(() => undefined);
    /** Waits for `work`, or throws `Stop` the moment the deadline passes or the panel aborts. */
    const step = <T>(work: Promise<T>): Promise<T> => Promise.race([work, stopped]);

    const connecting = Promise.resolve().then(() => connect(cdpUrl));
    let browser: CheckBrowser | undefined;
    let page: CheckPage | undefined;
    let aloneInWindow = false;
    try {
      browser = await step(connecting);
      const context = browser.contexts()[0];
      if (context === undefined) return { state: "failed", message: "The browser has no default window to show the check in." };
      const before = (await step(context.cookies(spec.url))).find((cookie) => cookie.name === spec.cookie)?.value;
      aloneInWindow = context.pages().length === 0;
      const opening = context.newPage();
      try {
        page = await step(opening);
      } catch (error) {
        // The deadline or an abort won while the tab was still opening: it will
        // exist later, in the owner's window, so tidy it up when it does.
        if (error instanceof Stop) void opening.then((late) => leaveLatePage(late, aloneInWindow)).catch(() => undefined);
        throw error;
      }
      try {
        await step(page.goto(spec.url, { waitUntil: "domcontentloaded" }));
      } catch (error) {
        if (error instanceof Stop) throw error;
        // A challenge page that is slow to settle is not a failure; one that
        // never opened is. A page the owner can still see is worth waiting on,
        // so only a page that is gone fails: the poll below carries on.
        if (page.isClosed()) {
          page = undefined;
          const cause = error instanceof Error ? error.message.split("\n")[0] : String(error);
          return { state: "failed", message: `The browser could not load the check page. (${cause})` };
        }
      }

      for (;;) {
        // The owner closed the page: they gave up.
        if (page.isClosed()) {
          page = undefined;
          return { state: "cancelled" };
        }
        const found = (await step(context.cookies(spec.url))).find((cookie) => cookie.name === spec.cookie);
        if (found !== undefined && found.value !== before) {
          return { state: "done" };
        }
        await step(sleep(pollMs));
      }
    } catch (error) {
      if (error instanceof Stop) return { state: error.state };
      return { state: "failed", message: error instanceof Error ? error.message.split("\n")[0] ?? "" : String(error) };
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
      if (page !== undefined && !page.isClosed()) {
        const open = page;
        // Never the window's last page: closing it would quit the browser.
        await withinCleanup(aloneInWindow ? open.goto(CHECK_OVER_PAGE) : open.close());
      }
      if (browser !== undefined) await withinCleanup(browser.close());
      // A connection that completes after we gave up is closed, not leaked.
      else void connecting.then((late) => late.close()).catch(() => undefined);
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
  /** JSON file `{ "<moduleId>": <epoch ms> }` that keeps passes across restarts. */
  readonly passedFile?: string;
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
  readonly #passedFile: string | undefined;

  constructor(options: HumanChecksOptions = {}) {
    this.#cdpUrl = options.cdpUrl === undefined || options.cdpUrl.trim() === "" ? undefined : options.cdpUrl.trim();
    this.#run = options.run ?? runHumanCheck();
    this.#now = options.now ?? Date.now;
    this.#retainMs = options.retainMs ?? 2 * 60_000;
    this.#passedFile = options.passedFile;
    if (this.#passedFile !== undefined) {
      try {
        const saved: unknown = JSON.parse(readFileSync(this.#passedFile, "utf8"));
        // An array or a scalar is not what this file ever holds: remember nothing.
        if (typeof saved === "object" && saved !== null && !Array.isArray(saved)) {
          for (const [id, at] of Object.entries(saved)) {
            if (typeof at === "number" && Number.isFinite(at)) this.#passed.set(id, at);
          }
        }
      } catch {
        // Missing or unreadable: no pass is remembered, and the notice comes back.
      }
    }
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

  /** When this connector's check last passed, (kept across restarts when a file is given). */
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
        if (outcome.state === "done") {
          this.#passed.set(moduleId, this.#now());
          this.#savePassed();
        }
        setTimeout(() => this.#sessions.delete(id), this.#retainMs).unref();
      });
    return { session: id };
  }

  #savePassed(): void {
    if (this.#passedFile === undefined) return;
    try {
      const staging = `${this.#passedFile}.tmp`;
      writeFileSync(staging, JSON.stringify(Object.fromEntries(this.#passed)), { mode: 0o600 });
      renameSync(staging, this.#passedFile);
    } catch {
      // The pass still holds in memory; only a restart forgets it.
    }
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
