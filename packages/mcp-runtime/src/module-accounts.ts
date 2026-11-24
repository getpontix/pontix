import { createHash } from "node:crypto";
import {
  PontixError,
  accountConflicts,
  accountSlot,
  discoverAccounts,
  primaryAccount,
  readAccounts,
  type AccountLister,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
  type RateLimiter,
  type createLogger,
} from "@pontix/core";
import type { AccountStatus, ServeOptions } from "./options.js";
import type { CredentialWriter, Persistence } from "./persist.js";
import { ModuleRuntime } from "./runtime.js";
import { describeError } from "./describe-error.js";

/** Where a module's primary account is named; `default` when nothing says. */
export function primaryNameFor(moduleId: string, options: Pick<ServeOptions, "accountsPath">): string {
  const accounts = options.accountsPath === undefined ? {} : readAccounts(options.accountsPath);
  return primaryAccount(accounts, moduleId);
}

/** A store that can list accounts. A plain `{ get }` source simply has only the primary one. */
function listerOf(store: CredentialSource | undefined): AccountLister | undefined {
  const candidate = store as Partial<AccountLister> | undefined;
  return typeof candidate?.accountsFor === "function" ? (candidate as AccountLister) : undefined;
}

/** The runtimes are keyed by slot; the primary account is the empty one. */
const PRIMARY = "";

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
  /** What each running account was last opened or reloaded with, as a digest of its stored fields. */
  readonly #digests = new Map<string, string>();
  /**
   * The values behind each digest, kept so an account's own write-back can be
   * folded in: a digest cannot be patched, and re-reading the store instead
   * would also swallow a change somebody else made to another field.
   */
  readonly #basis = new Map<string, Record<string, string>>();
  /** Write-backs since the account's last connect began, for ones made while it connects. */
  readonly #writes = new Map<string, Record<string, string>>();
  readonly #writer: (() => CredentialWriter | undefined) | undefined;
  /**
   * Accounts whose last reload was refused for a reason that retrying cannot
   * fix, with the digest that was refused: nothing logs in again with those
   * credentials, however many other files change, until the fields change.
   */
  readonly #refused = new Map<string, string>();
  #primary = "default";
  /** What the primary was called when the server started; write grants are bound to it. */
  #boundPrimary: string | undefined;
  /** Set once the module is switched off; a retired module never opens another session. */
  #retired = false;
  #conflicts: string[] = [];
  #names: string[] = ["default"];

  constructor(
    adapter: Adapter<AdapterSession>,
    env: NodeJS.ProcessEnv,
    limiter: RateLimiter,
    logger: ReturnType<typeof createLogger>,
    /** Where an adapter's `persistCredential` writes; absent means it refuses. */
    writer?: () => CredentialWriter | undefined,
  ) {
    this.#writer = writer;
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
    this.#boundPrimary ??= primary;
    this.#conflicts = accountConflicts(this.#adapter.id, this.#adapter.credentials, this.#env, listerOf(store), primary);
    for (const name of this.#conflicts) {
      this.#logger.warn("an account has the primary account's name, so it is not served; rename the primary or the account", {
        adapter: this.#adapter.id,
        account: name,
      });
    }
    this.#names = discoverAccounts(this.#adapter.id, this.#adapter.credentials, this.#env, listerOf(store), primary);

    const wanted = new Map<string, string>([[PRIMARY, primary]]);
    for (const name of this.#names.slice(1)) wanted.set(name, name);

    for (const slot of [...this.#runtimes.keys()]) {
      if (wanted.has(slot)) continue;
      const gone = this.#runtimes.get(slot);
      this.#runtimes.delete(slot);
      this.#digests.delete(slot);
      this.#basis.delete(slot);
      this.#writes.delete(slot);
      this.#refused.delete(slot);
      await gone?.retire().catch(() => undefined);
    }
    for (const slot of [...this.#problems.keys()]) if (!wanted.has(slot)) this.#problems.delete(slot);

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
          if (reload && digest !== this.#digests.get(slot) && digest !== this.#refused.get(slot)) {
            this.#writes.set(slot, {});
            const result = await running.reload(store);
            this.#refused.delete(slot);
            // Remembered only once the reload went through, so a transient
            // failure after a rotation is tried again on the next tick.
            if (result.problem === undefined) this.#take(slot, values);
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
        try {
          const values = this.#values(store, slot === PRIMARY ? undefined : name);
          this.#writes.set(slot, {});
          const runtime = await ModuleRuntime.open(
            this.#adapter,
            this.#env,
            store,
            this.#limiter,
            this.#logger,
            slot === PRIMARY ? undefined : name,
            this.#persistence(slot),
          );
          // Switched off while it was logging in: `retire` has already taken
          // its snapshot of the running accounts, so this one is nobody's to
          // close but ours. Kept, it would be a live session no one can reach.
          if (this.#retired) {
            await runtime.close();
            return;
          }
          this.#runtimes.set(slot, runtime);
          this.#take(slot, values);
          this.#problems.delete(slot);
          if (slot !== PRIMARY) this.#logger.info("account ready", { adapter: this.#adapter.id, account: name });
        } catch (error) {
          this.#problems.set(slot, describeError(error));
          this.#logger.warn("account unavailable", {
            adapter: this.#adapter.id,
            account: name,
            problem: describeError(error),
          });
        }
      }),
    );
    return retry;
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

  /**
   * Records what an account was opened or reloaded with. Write-backs made
   * while it was connecting are part of it: the session that made them holds
   * the value it just saved, so that is not a change to log in again for.
   */
  #take(slot: string, values: Record<string, string>): void {
    const taken = { ...values, ...this.#writes.get(slot) };
    this.#writes.delete(slot);
    this.#basis.set(slot, taken);
    this.#digests.set(slot, this.#hash(taken));
  }

  /** What `persistCredential` is wired to for one account. */
  #persistence(slot: string): Persistence {
    return {
      writer: () => this.#writer?.(),
      written: (field, value) => {
        this.#writes.set(slot, { ...this.#writes.get(slot), [field]: value });
        const basis = this.#basis.get(slot);
        if (basis === undefined) return;
        const next = { ...basis, [field]: value };
        this.#basis.set(slot, next);
        this.#digests.set(slot, this.#hash(next));
      },
    };
  }

  /** Whether any account is serving. */
  serving(): boolean {
    return this.#runtimes.size > 0;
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
    const name = account ?? this.#primary;
    if (!this.#names.includes(name)) {
      throw new PontixError(
        "invalid_input",
        `Unknown account "${name}" for ${this.#adapter.id}. Known accounts: ${this.#names.join(", ")}.`,
      );
    }
    const slot = accountSlot(name, this.#primary) ?? PRIMARY;
    const runtime = this.#runtimes.get(slot);
    if (runtime === undefined) {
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
      const serving = this.#runtimes.has(slot);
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
    const open = [...this.#runtimes.values()];
    this.#runtimes.clear();
    this.#digests.clear();
    this.#refused.clear();
    await Promise.allSettled(open.map((runtime) => runtime.retire()));
  }

  async close(): Promise<void> {
    const open = [...this.#runtimes.values()];
    this.#runtimes.clear();
    await Promise.allSettled(open.map((runtime) => runtime.close()));
  }
}
