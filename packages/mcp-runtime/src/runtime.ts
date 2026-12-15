import {
  PontixError,
  RateLimiter,
  TtlCache,
  createLogger,
  redact,
  resolveCredentials,
  validateBrowserAuth,
  validateBrowserOrigins,
  validateHumanCheck,
  validateServerUrlField,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type CredentialSource,
  type FileStore,
} from "@pontix/core";
import { BrowserPool } from "./browser.js";
import { refusingFileStore } from "./files.js";
import { persistFor, type Persistence } from "./persist.js";
import type { HeldSessionLock } from "./options.js";

/** How long an exclusive reload waits for calls in flight before closing the session anyway. */
export const DRAIN_MS = 30_000;

/** What `ModuleRuntime.open` takes beyond the connector, its credentials and its limits. */
export interface ModuleRuntimeOptions {
  /** Another account of the same connector; absent for the primary one. */
  readonly account?: string;
  /** What `persistCredential` may do; without it the call refuses. */
  readonly persistence?: Persistence;
  /**
   * Already held by the caller. On success the runtime owns it and lets go
   * after its last close; if this throws, it is still the caller's.
   */
  readonly lock?: HeldSessionLock;
  /** Exclusive connectors only: the bound on draining calls before a reload. */
  readonly drainMs?: number;
  /** What `AdapterContext.files` stores into; without it the call refuses. */
  readonly files?: FileStore;
  /**
   * The browser a connector with `browserOrigins` runs its calls in. The server
   * shares one across every module. Absent, the runtime keeps its own, built from
   * the host process environment (never the scoped credential env), and closes it
   * with itself; tests inject a fake one.
   */
  readonly browsers?: BrowserPool;
}

/** A live session, its context, and the write-backs that session has made. */
interface Connection {
  session: AdapterSession;
  context: AdapterContext;
  own: Readonly<Record<string, string>>;
}

/**
 * One module's live session, and the ability to replace it without a restart.
 *
 * The problem this exists for: change a connector's password and the running
 * server keeps using the old one. Credentials were resolved once at startup and
 * the session that logged in with them was captured by every tool handler, so
 * the only way to pick up a new password was to restart the MCP client — which
 * is a strange thing to ask of somebody who just edited a field in a web page.
 *
 * Nothing about this involves the client. The module is already registered and
 * its tools do not change; what changes is which session they run against. A
 * connector that was never available at startup is a different problem, because
 * its tools were never registered at all.
 */
export class ModuleRuntime {
  readonly #adapter: Adapter<AdapterSession>;
  readonly #logger: ReturnType<typeof createLogger>;
  /**
   * One limiter for the life of the process, never replaced.
   *
   * Politeness is owed to the upstream, not to a session. A reload that reset
   * the budget would make editing a password a way to spend it twice.
   */
  readonly #limiter: RateLimiter;
  /**
   * The declared credentials as the environment had them **before** the scrub.
   *
   * `scrubDeclaredCredentials` deletes them from `process.env` at startup so no
   * module can read another's — which means a reload cannot fall back to the
   * environment unless it was written down first. Without this, changing a
   * password in the panel would silently break a module configured by variable.
   */
  readonly #env: NodeJS.ProcessEnv;
  /**
   * Which account this runtime serves, as resolution wants it: absent for the
   * primary account, which reads exactly what it did before accounts existed.
   */
  readonly #account: string | undefined;
  /** Where `persistCredential` writes, and who hears about it. Absent: nowhere. */
  readonly #persistence: Persistence | undefined;
  /** Handed to every session this runtime connects, replacements included. */
  readonly #files: FileStore;
  /** The real browser of a connector that declared `browserOrigins`, kept for the runtime's life. */
  readonly #browsers: BrowserPool | undefined;
  /** Whether `#browsers` is this runtime's own, and so closed with it. */
  readonly #ownsBrowsers: boolean;
  /**
   * The cross-process lock of an exclusive connector, held from before the first
   * session opened until the last one closed. A reload keeps it: the account is
   * the same one, and giving it up between two sessions would let another
   * process in.
   */
  readonly #lock: HeldSessionLock | undefined;
  readonly #caches = new Map<string, TtlCache<unknown>>();

  /** How long an exclusive reload waits for calls in flight. */
  readonly #drainMs: number;

  #live: Connection;
  /** Sessions swapped out but still answering a call. Closed when they go idle. */
  readonly #retiring = new Map<AdapterSession, number>();
  /**
   * Every session of this runtime that has not finished closing: the live one
   * and each one parked in `#retiring`. The lock goes back only when this is
   * empty, because a lock released while any session is open lets another
   * process connect alongside it.
   */
  readonly #open = new Set<AdapterSession>();
  /** Sessions already closed, so a second close (a late lease, a retire) is not a second call. */
  readonly #closed = new WeakSet<AdapterSession>();
  #borrowed = 0;
  #dismissed = false;
  /** Exclusive reloads queue here, so only one replaces the session at a time. */
  #reloads: Promise<void> = Promise.resolve();
  /** Exclusive only: calls are refused while the live session is being drained and replaced. */
  #replacing = false;
  /** Exclusive only: why there is no session after a replacement failed to connect. */
  #down: string | undefined;
  /** Drains in progress, each woken when the last lease comes back. */
  #drainWaiters: Array<() => void> = [];

  private constructor(
    adapter: Adapter<AdapterSession>,
    logger: ReturnType<typeof createLogger>,
    limiter: RateLimiter,
    env: NodeJS.ProcessEnv,
    live: Connection,
    account: string | undefined,
    persistence: Persistence | undefined,
    lock: HeldSessionLock | undefined,
    drainMs: number,
    files: FileStore,
    browsers: BrowserPool | undefined,
    ownsBrowsers: boolean,
  ) {
    this.#files = files;
    this.#browsers = browsers;
    this.#ownsBrowsers = ownsBrowsers;
    this.#drainMs = drainMs;
    this.#open.add(live.session);
    this.#lock = lock;
    this.#account = account;
    this.#persistence = persistence;
    this.#adapter = adapter;
    this.#logger = logger;
    this.#limiter = limiter;
    this.#env = env;
    this.#live = live;
  }

  /**
   * Logs in and proves it works, or throws.
   *
   * The healthcheck is deliberately inside this: a module is either usable or
   * it is not, and finding out on the first tool call is how a connector looks
   * broken to whoever asked a question rather than to whoever configured it.
   */
  static async open(
    adapter: Adapter<AdapterSession>,
    env: NodeJS.ProcessEnv,
    store: CredentialSource | undefined,
    limiter: RateLimiter,
    logger: ReturnType<typeof createLogger>,
    options: ModuleRuntimeOptions = {},
  ): Promise<ModuleRuntime> {
    const { account, persistence, lock, drainMs = DRAIN_MS, files = refusingFileStore } = options;
    // Only a connector that declared origins gets a browser, and a pool of its
    // own unless the caller shares one. Declaring them wrongly fails here, before
    // any session opens.
    let browsers: BrowserPool | undefined;
    if (adapter.browserOrigins !== undefined) {
      validateBrowserOrigins(adapter.browserOrigins);
      browsers = options.browsers ?? new BrowserPool(process.env);
    }
    // After the origins, because the check's url must be on one of them; a
    // `humanCheck` without `browserOrigins` fails here too.
    if (adapter.humanCheck !== undefined) validateHumanCheck(adapter.humanCheck, adapter.browserOrigins, adapter);
    // Same order reason: the token's page and hosts must be declared origins.
    if (adapter.browserAuth !== undefined) validateBrowserAuth(adapter.browserAuth, adapter.browserOrigins, adapter);
    // A server URL declared twice, secret or optional is the connector's bug.
    validateServerUrlField(adapter.credentials);
    let live: Connection;
    try {
      live = await ModuleRuntime.#connect(adapter, env, store, limiter, logger, account, persistence, files, browsers);
    } catch (error) {
      if (options.browsers === undefined) await browsers?.close();
      throw error;
    }
    return new ModuleRuntime(adapter, logger, limiter, env, live, account, persistence, lock, drainMs, files, browsers, options.browsers === undefined);
  }

  static async #connect(
    adapter: Adapter<AdapterSession>,
    env: NodeJS.ProcessEnv,
    store: CredentialSource | undefined,
    limiter: RateLimiter,
    logger: ReturnType<typeof createLogger>,
    account: string | undefined,
    persistence: Persistence | undefined,
    files: FileStore,
    browsers: BrowserPool | undefined,
  ): Promise<Connection> {
    const credentials = resolveCredentials(adapter.credentials, env, adapter.id, store, account);
    // Which fields resolved, at --log-level debug, without printing a secret to
    // say so. This is the call site `redact` was written for.
    logger.debug("credentials resolved", redact(adapter.credentials, credentials));

    const { persist, own } = persistFor(adapter, account, credentials, env, store, logger, persistence);
    const origins = adapter.browserOrigins;
    const browser =
      browsers !== undefined && origins !== undefined && (await browsers.available())
        ? browsers.host(adapter.id, origins, account, {
            sharedContext: adapter.humanCheck !== undefined,
            ...(adapter.browserAuth === undefined ? {} : { auth: adapter.browserAuth }),
          })
        : undefined;
    const context: AdapterContext = {
      credentials,
      logger,
      limiter,
      persistCredential: persist,
      files,
      ...(browser === undefined ? {} : { browser }),
    };
    const session = await adapter.createSession(context);
    try {
      await session.healthcheck();
    } catch (error) {
      // It opened. Whatever it opened is released before the failure travels.
      await session.close().catch(() => undefined);
      throw error;
    }
    return { session, context, own };
  }

  /**
   * The session to run a call against, and a lease to give back.
   *
   * Taken per call rather than captured once, which is the whole mechanism: a
   * call that starts after a reload runs against the new session, and one that
   * started before it finishes against the old.
   */
  borrow(): { session: AdapterSession; context: AdapterContext; done: () => void } {
    // Only an exclusive reload ever sets either: it closes the session before it
    // opens the next, so for a moment there is none to hand out.
    if (this.#down !== undefined) throw new PontixError("upstream_unavailable", this.#down);
    if (this.#replacing) {
      throw new PontixError(
        "upstream_unavailable",
        `${this.#adapter.id} is reconnecting after a credentials change; try again in a moment.`,
      );
    }
    const { session, context } = this.#live;
    this.#borrowed += 1;
    const taken = session;
    let given = false;
    return {
      session,
      context,
      done: () => {
        // Guarded, because a lease returned twice would close a session that is
        // still in use by somebody else's call.
        if (given) return;
        given = true;
        // Closed under it (the drain ran out): nothing left to account for.
        if (this.#closed.has(taken)) return;
        if (taken === this.#live.session) {
          this.#borrowed -= 1;
          if (this.#borrowed === 0) this.#wakeDrainWaiters();
          // The last call of a runtime that was let go: nothing can borrow
          // from it any more, so this is when the session is released.
          if (this.#dismissed && this.#borrowed === 0) {
            void this.#shut(taken)
              .then(() => this.#closeBrowsers())
              .then(() => this.#releaseLockIfAllClosed());
          }
          return;
        }
        this.#releaseRetired(taken);
      },
    };
  }

  /** Lets go of the browser this runtime opened for its connector, if it did. */
  async #closeBrowsers(): Promise<void> {
    if (this.#ownsBrowsers) await this.#browsers?.close().catch(() => undefined);
  }

  /** Whether there is a session to serve from. False only after an exclusive reconnect failed. */
  connected(): boolean {
    return this.#down === undefined;
  }

  /**
   * Closes a session once, and takes it off the open list when it is done, so
   * the lock can follow the last of them.
   */
  async #shut(session: AdapterSession): Promise<void> {
    if (this.#closed.has(session)) return;
    this.#closed.add(session);
    try {
      await session.close();
    } catch (error) {
      // A session that will not close cannot be helped: it is as closed as it
      // will get, so it still leaves the open list and the lock still goes back.
      this.#logger.warn("a session did not close cleanly", {
        adapter: this.#adapter.id,
        problem: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.#open.delete(session);
    }
  }

  /**
   * Gives the lock back once every session of this runtime has closed, and not
   * while a replacement is connecting: that session is about to be open too.
   */
  async #releaseLockIfAllClosed(): Promise<void> {
    if (this.#open.size > 0 || this.#replacing) return;
    await this.#lock?.release().catch(() => undefined);
  }

  /** Wakes every drain that was waiting for the calls in flight to finish. */
  #wakeDrainWaiters(): void {
    const waiting = this.#drainWaiters;
    this.#drainWaiters = [];
    for (const wake of waiting) wake();
  }

  /**
   * What the live session has saved through `persistCredential`, by field.
   * Only that session's: one that was swapped out, or a connect that failed,
   * is not part of what is being served.
   */
  held(): Readonly<Record<string, string>> {
    return this.#live.own;
  }

  /** The caches this account's tools share, which outlive a session but not a reload. */
  caches(): Map<string, TtlCache<unknown>> {
    return this.#caches;
  }

  /**
   * The cache for one tool, created on first use and never replaced.
   *
   * Per runtime, so two accounts of one connector never share an answer: what
   * one account was told is not what the other would be.
   */
  cacheFor(tool: string, ttlMs: number): TtlCache<unknown> {
    let cache = this.#caches.get(tool);
    if (cache === undefined) {
      cache = new TtlCache<unknown>(ttlMs);
      this.#caches.set(tool, cache);
    }
    return cache;
  }

  /**
   * Picks up whatever the credentials are now.
   *
   * The new session has to log in and pass its healthcheck **before** anything
   * is swapped. A typo in a password must not take down a connector that was
   * working a second ago, so a failed reload changes nothing and says why.
   *
   * @returns whether the session was replaced.
   */
  async reload(
    store: CredentialSource | undefined,
  ): Promise<{ swapped: boolean; problem?: string; retryable?: boolean }> {
    if (this.#adapter.exclusiveSession === true) {
      // One at a time: two overlapping replacements would each close the old
      // session and each connect a new one, which is exactly two sessions.
      const run = this.#reloads.then(() => this.#reloadExclusive(store));
      this.#reloads = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    }
    let next: Connection;
    try {
      next = await ModuleRuntime.#connect(this.#adapter, this.#env, store, this.#limiter, this.#logger, this.#account, this.#persistence, this.#files, this.#browsers);
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      this.#logger.warn("kept the working session; the new credentials did not check out", {
        adapter: this.#adapter.id,
        ...(this.#account === undefined ? {} : { account: this.#account }),
        problem,
      });
      return { swapped: false, problem, retryable: isTransient(error) };
    }

    // Let go while the new session was logging in: `retire` closed (or queued
    // the close of) the one it knew of, so swapping this one in would leave it
    // open with no one left to close it.
    if (this.#dismissed) {
      await next.session.close().catch(() => undefined);
      return { swapped: false };
    }

    const previous = this.#live.session;
    const outstanding = this.#borrowed;
    this.#live = next;
    this.#open.add(next.session);
    this.#borrowed = 0;
    // Emptied, not dropped. Answers held in them were fetched as whoever was
    // signed in before, and serving one of those to whoever is signed in now
    // would be the worst kind of stale — but the map itself is populated once,
    // at registration, so removing an entry would silently stop caching instead.
    for (const cache of this.#caches.values()) cache.clear();

    if (outstanding === 0) await this.#shut(previous);
    else this.#retiring.set(previous, outstanding);

    this.#logger.info("credentials reloaded", {
      adapter: this.#adapter.id,
      ...(this.#account === undefined ? {} : { account: this.#account }),
    });
    return { swapped: true };
  }

  /**
   * Replaces the session of a connector that allows only one at a time.
   *
   * The other way round from `reload`: two sessions open together is the one
   * thing the upstream will not take, so the old one is closed before the new
   * one logs in. Calls in flight get `drainMs` to finish, new ones are refused
   * meanwhile, and what is still running after that fails when the session
   * closes under it. The lock is held from start to finish.
   *
   * The price is the guarantee `reload` gives: if the new credentials do not
   * check out there is no working session to fall back to. The account is
   * unavailable with the reason, and tried again like any failed reload.
   */
  async #reloadExclusive(
    store: CredentialSource | undefined,
  ): Promise<{ swapped: boolean; problem?: string; retryable?: boolean }> {
    if (this.#dismissed) return { swapped: false };
    this.#replacing = true;
    let next: Connection | undefined;
    try {
      await this.#drain();
      if (this.#borrowed > 0) {
        this.#logger.warn("closing the session with calls still running; they will fail", {
          adapter: this.#adapter.id,
          calls: this.#borrowed,
        });
      }
      this.#borrowed = 0;
      await this.#shut(this.#live.session);
      // Swapped out of the retiring list's way too: an exclusive runtime has none
      // in practice, but any that exist go before the new session opens.
      await Promise.all([...this.#retiring.keys()].map((session) => this.#shut(session)));
      this.#retiring.clear();

      if (this.#dismissed) return { swapped: false };
      try {
        next = await ModuleRuntime.#connect(this.#adapter, this.#env, store, this.#limiter, this.#logger, this.#account, this.#persistence, this.#files, this.#browsers);
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        this.#down = problem;
        this.#logger.warn("no session after the new credentials did not check out", {
          adapter: this.#adapter.id,
          ...(this.#account === undefined ? {} : { account: this.#account }),
          problem,
        });
        return { swapped: false, problem, retryable: isTransient(error) };
      }
      if (this.#dismissed) {
        await next.session.close().catch(() => undefined);
        return { swapped: false };
      }
      this.#live = next;
      this.#open.add(next.session);
      this.#down = undefined;
      for (const cache of this.#caches.values()) cache.clear();
      this.#logger.info("credentials reloaded", {
        adapter: this.#adapter.id,
        ...(this.#account === undefined ? {} : { account: this.#account }),
      });
      return { swapped: true };
    } finally {
      this.#replacing = false;
      // A retire that came while this was in progress could not give the lock
      // back without letting another process in beside the session being opened.
      if (this.#dismissed) await this.#releaseLockIfAllClosed();
    }
  }

  /** Waits for calls in flight, for at most `drainMs`. */
  #drain(): Promise<void> {
    if (this.#borrowed === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, this.#drainMs);
      timer.unref();
      this.#drainWaiters.push(finish);
    });
  }

  #releaseRetired(session: AdapterSession): void {
    const left = (this.#retiring.get(session) ?? 1) - 1;
    if (left > 0) {
      this.#retiring.set(session, left);
      return;
    }
    this.#retiring.delete(session);
    void this.#shut(session).then(() => this.#releaseLockIfAllClosed());
  }

  /**
   * Lets this runtime go without cutting off a call that is using it.
   *
   * Closed at once when nothing holds a lease; otherwise when the last lease
   * comes back, the way a session swapped out by `reload` is. For an account
   * that was removed: new calls are refused by whoever routes them, and the
   * one already running still finishes against a live session.
   */
  async retire(): Promise<void> {
    this.#dismissed = true;
    // Only the live session: one a reload already swapped out closes on its
    // own leases, and is not this call's to cut short.
    if (this.#borrowed === 0) {
      await this.#shut(this.#live.session);
      await this.#closeBrowsers();
    }
    // The lock waits for every session, including those still parked.
    await this.#releaseLockIfAllClosed();
  }

  async close(): Promise<void> {
    // Like `retire`: a reload that finishes after this closes what it opened.
    this.#dismissed = true;
    const open = [this.#live.session, ...this.#retiring.keys()];
    this.#retiring.clear();
    await Promise.allSettled(open.map((session) => this.#shut(session)));
    await this.#closeBrowsers();
    this.#wakeDrainWaiters();
    // Not unconditionally: a reload that is connecting right now gives the lock
    // back itself once it has closed the session it opens.
    await this.#releaseLockIfAllClosed();
  }
}

/**
 * Whether a failed login is worth trying again with the same credentials.
 *
 * A refusal (wrong password, missing field, a 4xx other than a timeout or a
 * rate limit) will be refused again, and every try is a login upstream, so
 * only a failure that can pass by itself is transient: the network, a timeout,
 * a 5xx, a rate limit. An error that is not a `PontixError` came from below the
 * adapter's own taxonomy (a socket, a DNS lookup), so it counts as transient.
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof PontixError)) return true;
  switch (error.code) {
    case "rate_limited":
    case "outcome_unknown":
      return true;
    case "upstream_unavailable": {
      const status = error.upstreamStatus;
      return status === undefined || status >= 500 || status === 408 || status === 429;
    }
    default:
      return false;
  }
}
