import { createHash } from "node:crypto";
import {
  PontixError,
  accountConflicts,
  DEFAULT_ACCOUNT,
  LEGACY_ACCOUNT,
  canonicalAccount,
  discoverAccounts,
  namedAccounts,
  primaryAccount,
  readAccounts,
  type AccountLister,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type RateLimiter,
  type createLogger,
} from "@pontix/core";
import type { AccountStatus, FileStoreHost, HeldSessionLock, ServeOptions, SessionLocks } from "./options.js";
import type { BrowserPool } from "./browser.js";
import type { CredentialWriter, Persistence } from "./persist.js";
import { ModuleRuntime, isTransient } from "./runtime.js";
import { MAX_RETRY_MS, POLL_MS } from "./timing.js";
import { describeError } from "./describe-error.js";

/**
 * Where a module's primary account is named; `principal` when nothing says.
 *
 * @param taken the module's named accounts (`ModuleAccounts.named`), so an
 *   unnamed primary steps aside for a named account called `principal`.
 */
export function primaryNameFor(
  moduleId: string,
  options: Pick<ServeOptions, "accountsPath">,
  taken: readonly string[] = [],
): string {
  const accounts = options.accountsPath === undefined ? {} : readAccounts(options.accountsPath);
  return primaryAccount(accounts, moduleId, taken);
}

/** A store that can list accounts. A plain `{ get }` source simply has only the primary one. */
function listerOf(store: CredentialSource | undefined): AccountLister | undefined {
  const candidate = store as Partial<AccountLister> | undefined;
  return typeof candidate?.accountsFor === "function" ? (candidate as AccountLister) : undefined;
}

/** How soon an account asks again when the holder of its lock is this very process. */
const OWN_CLOSE_POLL_MS = 100;

/** The runtimes are keyed by slot; the primary account is the empty one. */
const PRIMARY = "";

/**
 * The lock file's name for one account. The primary is the module alone, so
 * renaming it does not change which lock it takes; any other account is
 * `module@name`. Each part is encoded, so neither can reach out of the directory.
 */
function lockKey(moduleId: string, slot: string): string {
  const module = encodeURIComponent(moduleId);
  return slot === PRIMARY ? module : `${module}@${encodeURIComponent(slot)}`;
}

/** What a `ModuleAccounts` may be given beyond the connector itself. */
export interface ModuleAccountsOptions {
  /** Where an adapter's `persistCredential` writes; absent means it refuses. */
  readonly writer?: () => CredentialWriter | undefined;
  /** Absent: no cross-process locking, even for a connector that asks for it. */
  readonly locks?: SessionLocks;
  /** How often a lock held by another process is asked for again. */
  readonly lockPollMs?: number;
  /** How long an exclusive reload waits for calls in flight before closing anyway. */
  readonly drainMs?: number;
  /** Where each account's `files` stores; absent means it refuses. */
  readonly files?: FileStoreHost;
  /** The server's one browser, handed to every runtime; absent, each runtime keeps its own. */
  readonly browsers?: BrowserPool;
  /** Told when a background ask changed what an account reports, so published status follows. */
  readonly changed?: () => void;
}

/** What opening one account came to. */
type Opened = { readonly state: "ready" | "waiting" | "retired" } | { readonly state: "failed"; readonly transient: boolean };

/**
 * Every account of one module, each with its own session.
 *
 * Keyed by slot rather than by name, so renaming the primary account changes
 * what it is called and nothing else: same session, same credentials. The
 * rate limiter is the one the module owns and is shared by all of them — the
 * upstream is the same, and usually so is the address it sees.
 */
export class ModuleAccounts {
  readonly #adapter: Adapter<AdapterSession>;
  readonly #env: NodeJS.ProcessEnv;
  readonly #limiter: RateLimiter;
  readonly #logger: ReturnType<typeof createLogger>;
  readonly #runtimes = new Map<string, ModuleRuntime>();
  /** Why an account is not serving, as `describeError` words it. */
  readonly #problems = new Map<string, string>();
  /**
   * What the store showed for each running account's declared fields just
   * before its live session connected. What that session holds is this plus its
   * own write-backs (`ModuleRuntime.held`), so a write by any other session —
   * one a reload swapped out, say — is never mistaken for the live one's: the
   * store then differs from what the session holds, and the next sync reloads.
   */
  readonly #basis = new Map<string, Record<string, string>>();
  /** Accounts being opened right now, which have no runtime yet but are not gone. */
  readonly #opening = new Set<string>();
  readonly #writer: (() => CredentialWriter | undefined) | undefined;
  /**
   * Accounts whose last reload was refused for a reason that retrying cannot
   * fix, with the digest that was refused: nothing logs in again with those
   * credentials, however many other files change, until the fields change.
   */
  readonly #refused = new Map<string, string>();
  /**
   * Exclusive accounts that cannot open because another process holds their
   * lock, and the timer that asks again. Not bounded by `MAX_RETRIES`: the
   * holder may stay for days, and what is waited for is its exit.
   */
  readonly #waiting = new Set<string>();
  readonly #pollers = new Map<string, NodeJS.Timeout>();
  /** Consecutive failed opens after the lock was won, per slot, for the backoff. */
  readonly #pollFailures = new Map<string, number>();
  readonly #locks: SessionLocks | undefined;
  readonly #lockPollMs: number;
  readonly #drainMs: number | undefined;
  readonly #files: FileStoreHost | undefined;
  readonly #browsers: BrowserPool | undefined;
  readonly #changed: () => void;
  #store: CredentialSource | undefined;
  #primary: string = DEFAULT_ACCOUNT;
  /** What the primary was called when the server started; write grants are bound to it. */
  #boundPrimary: string | undefined;
  /** Whether `default` meant the primary when the server started, so a grant for it still does. */
  #boundLegacy = false;
  /** Set once the module is switched off; a retired module never opens another session. */
  #retired = false;
  #conflicts: string[] = [];
  #names: string[] = [DEFAULT_ACCOUNT];

  constructor(
    adapter: Adapter<AdapterSession>,
    env: NodeJS.ProcessEnv,
    limiter: RateLimiter,
    logger: ReturnType<typeof createLogger>,
    options: ModuleAccountsOptions = {},
  ) {
    this.#changed = options.changed ?? (() => undefined);
    this.#locks = options.locks;
    this.#lockPollMs = options.lockPollMs ?? POLL_MS;
    this.#drainMs = options.drainMs;
    this.#writer = options.writer;
    this.#files = options.files;
    this.#browsers = options.browsers;
    this.#adapter = adapter;
    this.#env = env;
    this.#limiter = limiter;
    this.#logger = logger;
  }

  /**
   * Brings the running accounts in line with what exists now.
   *
   * Existing accounts are reloaded (when asked), accounts that appeared are
   * started, and accounts that are gone are closed. A failure belongs to its
   * account: one with a typo in its password is reported as unavailable and
   * the others carry on.
   *
   * @returns whether an account's reload failed and is worth trying again: its
   *   new credentials were not remembered as taken up, so the next call retries.
   */
  async sync(store: CredentialSource | undefined, primary: string, reload: boolean): Promise<boolean> {
    // A reload tick that was already running when the module was switched off
    // must not open a session nobody will ever close.
    if (this.#retired) return false;
    this.#primary = primary;
    this.#store = store;
    const firstSync = this.#boundPrimary === undefined;
    this.#boundPrimary ??= primary;
    this.#conflicts = accountConflicts(this.#adapter.id, this.#adapter.credentials, this.#env, listerOf(store), primary);
    for (const name of this.#conflicts) {
      this.#logger.warn("an account has the primary account's name, so it is not served; rename the primary or the account", {
        adapter: this.#adapter.id,
        account: name,
      });
    }
    this.#names = discoverAccounts(this.#adapter.id, this.#adapter.credentials, this.#env, listerOf(store), primary);
    if (firstSync) this.#boundLegacy = canonicalAccount(LEGACY_ACCOUNT, primary, this.#names.slice(1)) === primary;

    const wanted = new Map<string, string>([[PRIMARY, primary]]);
    for (const name of this.#names.slice(1)) wanted.set(name, name);

    for (const slot of [...this.#runtimes.keys()]) {
      if (wanted.has(slot)) continue;
      const gone = this.#runtimes.get(slot);
      this.#runtimes.delete(slot);
      this.#basis.delete(slot);
      this.#refused.delete(slot);
      await gone?.retire().catch(() => undefined);
    }
    for (const slot of [...this.#problems.keys()]) if (!wanted.has(slot)) this.#problems.delete(slot);
    for (const slot of [...this.#waiting, ...this.#pollers.keys()]) if (!wanted.has(slot)) this.#stopWaiting(slot);

    let retry = false;
    await Promise.allSettled(
      [...wanted].map(async ([slot, name]) => {
        const running = this.#runtimes.get(slot);
        if (running !== undefined) {
          // Only an account whose stored fields changed logs in again: a
          // rename of the primary, or another account's new password, must
          // not cost this one a login (and a login is a call upstream).
          const values = this.#values(store, slot === PRIMARY ? undefined : name);
          const digest = this.#hash(values);
          // An exclusive runtime whose reconnect failed has no session at all, so
          // it is tried again whatever the stored fields say now.
          const stale = digest !== this.#heldDigest(slot, running) || !running.connected();
          if (reload && stale && digest !== this.#refused.get(slot)) {
            const result = await running.reload(store);
            this.#refused.delete(slot);
            // Remembered only once the reload went through, so a transient
            // failure after a rotation is tried again on the next tick.
            if (result.problem === undefined) this.#basis.set(slot, values);
            // The working session was kept; the status says why the new
            // credentials were not taken up.
            if (result.problem !== undefined) {
              if (result.retryable === false) {
                // A refusal is not tried again until the fields change.
                this.#refused.set(slot, digest);
                this.#problems.set(slot, `${result.problem} (not retried until this account's credentials change)`);
              } else {
                this.#problems.set(slot, result.problem);
                retry = true;
              }
            } else this.#problems.delete(slot);
          }
          return;
        }
        await this.#open(slot, name, store);
      }),
    );
    return retry;
  }


  /**
   * Opens one account that has no runtime yet, inside its own failure boundary.
   *
   * An exclusive connector takes its lock first. Losing it is not a failure: the
   * account is reported as unavailable with the holder's pid and asked again
   * until the lock frees.
   */
  async #open(slot: string, name: string, store: CredentialSource | undefined): Promise<Opened> {
    let lock: Awaited<ReturnType<SessionLocks["tryAcquire"]>> | undefined;
    try {
      const values = this.#values(store, slot === PRIMARY ? undefined : name);
      this.#opening.add(slot);
      if (this.#locks !== undefined && this.#adapter.exclusiveSession === true) {
        lock = await this.#locks.tryAcquire(lockKey(this.#adapter.id, slot));
        if (!lock.acquired) {
          const own = lock.reason === "held" && lock.heldBy === this.#locks.pid;
          const problem =
            lock.reason === "contended"
              ? "another Pontix process is taking this session over; trying again"
              : own
                ? `in use by this Pontix process (pid ${lock.heldBy}), which is still closing the previous session`
                : `in use by another Pontix process (pid ${lock.heldBy})`;
          if (this.#problems.get(slot) !== problem) {
            this.#logger.warn("account waiting for another process to let go of its session", {
              adapter: this.#adapter.id,
              account: name,
              problem,
            });
          }
          this.#problems.set(slot, problem);
          this.#pollFailures.delete(slot);
          this.#waiting.add(slot);
          // Our own previous session closing is a matter of moments, not of
          // another process deciding to exit, so ask again sooner.
          this.#watch(slot, name, own ? Math.min(this.#lockPollMs, OWN_CLOSE_POLL_MS) : this.#lockPollMs);
          return { state: "waiting" };
        }
        // Switched off while the lock was being taken.
        if (this.#retired) {
          await lock.release();
          return { state: "retired" };
        }
      }
      const account = slot === PRIMARY ? undefined : name;
      const files = this.#files?.forModule(this.#adapter.id, account);
      const runtime = await ModuleRuntime.open(this.#adapter, this.#env, store, this.#limiter, this.#logger, {
        ...(account === undefined ? {} : { account }),
        persistence: this.#persistence(slot),
        ...(lock?.acquired === true ? { lock } : {}),
        ...(this.#drainMs === undefined ? {} : { drainMs: this.#drainMs }),
        ...(files === undefined ? {} : { files }),
        ...(this.#browsers === undefined ? {} : { browsers: this.#browsers }),
      });
      // Switched off while it was logging in: `retire` has already taken
      // its snapshot of the running accounts, so this one is nobody's to
      // close but ours. Kept, it would be a live session no one can reach.
      if (this.#retired) {
        await runtime.close();
        return { state: "retired" };
      }
      this.#runtimes.set(slot, runtime);
      this.#basis.set(slot, values);
      this.#problems.delete(slot);
      this.#stopWaiting(slot);
      if (slot !== PRIMARY) this.#logger.info("account ready", { adapter: this.#adapter.id, account: name });
      return { state: "ready" };
    } catch (error) {
      // A session that never opened holds nothing, so the lock goes back now.
      if (lock?.acquired === true) await lock.release().catch(() => undefined);
      this.#problems.set(slot, describeError(error));
      this.#waiting.delete(slot);
      this.#logger.warn("account unavailable", {
        adapter: this.#adapter.id,
        account: name,
        problem: describeError(error),
      });
      return { state: "failed", transient: isTransient(error) };
    } finally {
      this.#opening.delete(slot);
    }
  }

  /** Asks again for an account that was waiting on a lock, until it opens or is let go. */
  #watch(slot: string, name: string, delayMs: number): void {
    clearTimeout(this.#pollers.get(slot));
    const timer = setTimeout(() => {
      this.#pollers.delete(slot);
      const wanted = slot === PRIMARY || this.#names.includes(name);
      if (this.#retired || !wanted || this.#runtimes.has(slot) || this.#opening.has(slot)) {
        this.#stopWaiting(slot);
        return;
      }
      void this.#open(slot, name, this.#store).then((outcome) => {
        if (!this.#retired) this.#changed();
        if (outcome.state === "waiting") return; // #open scheduled the next ask
        if (outcome.state !== "failed" || !outcome.transient) return;
        // The lock was won and the login failed for a reason that can pass: try
        // again, slower each time, because every try is a login upstream.
        const failures = (this.#pollFailures.get(slot) ?? 0) + 1;
        this.#pollFailures.set(slot, failures);
        this.#watch(slot, name, Math.min(this.#lockPollMs * 2 ** failures, MAX_RETRY_MS));
      });
    }, delayMs);
    // Unreferenced, like every other poll here: a stdio server exits with its client.
    timer.unref();
    this.#pollers.set(slot, timer);
  }

  #stopWaiting(slot: string): void {
    clearTimeout(this.#pollers.get(slot));
    this.#pollers.delete(slot);
    this.#waiting.delete(slot);
    this.#pollFailures.delete(slot);
  }

  /**
   * Whether an exclusive account is waiting for another process to let go of
   * it. A module in that state is registered, so its tools work the moment the
   * lock frees, with nothing for the client to reconnect.
   */
  waiting(): boolean {
    return this.#waiting.size > 0;
  }

  /** One account's stored values for the declared fields; an absent one is empty. */
  #values(store: CredentialSource | undefined, account: string | undefined): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of this.#adapter.credentials.fields) {
      values[field.name] = store?.get(this.#adapter.id, field.name, account) ?? "";
    }
    return values;
  }

  /**
   * A digest of one account's stored credential values. Never logged or kept
   * in the clear: it only says whether something changed.
   */
  #hash(values: Record<string, string>): string {
    const hash = createHash("sha256");
    for (const field of this.#adapter.credentials.fields) {
      hash.update(`${field.name}=${values[field.name] ?? ""}\0`);
    }
    return hash.digest("hex");
  }

  /** A digest of what the live session of `slot` holds: its connect-time values and its own write-backs. */
  #heldDigest(slot: string, runtime: ModuleRuntime): string {
    return this.#hash({ ...this.#basis.get(slot), ...runtime.held() });
  }

  /**
   * What `persistCredential` is wired to for one account. Writing is refused
   * once the module is switched off or the account is gone: a session that is
   * only finishing its last call must not touch the store, or bring back state
   * for a slot nobody tracks any more.
   */
  #persistence(slot: string): Persistence {
    return {
      writer: () => this.#writer?.(),
      alive: () => !this.#retired && (this.#runtimes.has(slot) || this.#opening.has(slot)),
    };
  }

  /** Whether any account is serving. */
  serving(): boolean {
    return [...this.#runtimes.values()].some((runtime) => runtime.connected());
  }

  /** The account names that clash with the primary's and so are not served. */
  conflicts(): readonly string[] {
    return this.#conflicts;
  }

  /**
   * What the primary was called when the server started. A write grant naming
   * an account is bound to the slot that name meant then, so renaming the
   * primary later does not move the grant to a different session.
   */
  boundPrimary(): string {
    return this.#boundPrimary ?? this.#primary;
  }

  /**
   * Whether a write grant naming `default` meant the primary when the server
   * started: it did, unless an account really called `default` existed.
   */
  boundLegacyPrimary(): boolean {
    return this.#boundLegacy;
  }

  /** The named accounts the store and the environment hold now, for `primaryNameFor`. */
  named(store: CredentialSource | undefined): string[] {
    return namedAccounts(this.#adapter.id, this.#adapter.credentials, this.#env, listerOf(store));
  }

  /** The primary account's name now. */
  primary(): string {
    return this.#primary;
  }

  /** Every account, primary first. */
  names(): readonly string[] {
    return this.#names;
  }

  /**
   * The runtime a call is for. Omitting the account means the primary one.
   *
   * @throws a `PontixError` naming the accounts that do exist, so a model that
   *   guessed a name can correct itself.
   */
  resolve(account: string | undefined): { runtime: ModuleRuntime; name: string; primary: boolean } {
    // `default` is the primary's old name, unless a real account has it.
    const name = account === undefined ? this.#primary : canonicalAccount(account, this.#primary, this.#names.slice(1));
    if (!this.#names.includes(name)) {
      throw new PontixError(
        "invalid_input",
        `Unknown account "${name}" for ${this.#adapter.id}. Known accounts: ${this.#names.join(", ")}.`,
      );
    }
    // `name` is already canonical, so it is the primary or it is not.
    const slot = name === this.#primary ? PRIMARY : name;
    const runtime = this.#runtimes.get(slot);
    if (runtime === undefined || !runtime.connected()) {
      throw new PontixError(
        "upstream_unavailable",
        `Account "${name}" of ${this.#adapter.id} is not available: ${this.#problems.get(slot) ?? "it did not start"}`,
      );
    }
    return { runtime, name, primary: slot === PRIMARY };
  }

  /** One row per account, primary first. */
  rows(): AccountStatus[] {
    return this.#names.map((name, index) => {
      const slot = index === 0 ? PRIMARY : name;
      const problem = this.#problems.get(slot);
      const serving = this.#runtimes.get(slot)?.connected() === true;
      return {
        name,
        primary: index === 0,
        state: serving ? "ready" : "unavailable",
        ...(problem === undefined ? {} : { problem }),
      };
    });
  }

  /** What went wrong for the module as a whole, when no account is serving. */
  problem(): string | undefined {
    const rows = this.rows().filter((row) => row.problem !== undefined);
    if (rows.length === 0) return undefined;
    if (rows.length === 1 && this.#names.length === 1) return rows[0]?.problem;
    return rows.map((row) => `account "${row.name}": ${row.problem}`).join("; ");
  }

  /**
   * Lets every account go without cutting off a call that is using it.
   *
   * For a module switched off while the server runs: its tools are already
   * gone from every server, so nothing new arrives, and a call that was already
   * in flight still finishes against a live session, which closes when the last
   * of them returns. `close` is the shutdown version, which does not wait.
   */
  async retire(): Promise<void> {
    this.#retired = true;
    this.#stopAllWaiting();
    const open = [...this.#runtimes.values()];
    this.#runtimes.clear();
    this.#basis.clear();
    this.#refused.clear();
    await Promise.allSettled(open.map((runtime) => runtime.retire()));
  }

  async close(): Promise<void> {
    // Nothing may open after a shutdown, least of all an exclusive session whose
    // lock this process would then take with it.
    this.#retired = true;
    this.#stopAllWaiting();
    const open = [...this.#runtimes.values()];
    this.#runtimes.clear();
    await Promise.allSettled(open.map((runtime) => runtime.close()));
  }

  #stopAllWaiting(): void {
    for (const slot of [...this.#waiting, ...this.#pollers.keys()]) this.#stopWaiting(slot);
  }
}
