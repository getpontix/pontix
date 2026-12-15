import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  linkSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertAccountName, isAccountName } from "./accounts.js";
import type { FieldChanges } from "./server-url.js";

/**
 * Credentials kept in one encrypted file instead of one environment variable
 * each.
 *
 * The point is arithmetic before it is anything else: four variables for two
 * connectors becomes eight for four, and editing that file by hand is the step
 * people get wrong. One key in the environment, every value typed once through
 * an interface, and adding a connector adds no variables at all.
 *
 * **What this protects, precisely.** A copy of this file — in a backup, on a
 * disk somebody kept, in a directory synced somewhere it should not be — is
 * useless without the key, which lives in the environment and not beside it.
 *
 * **What it does not protect.** A compromised host. `pontix serve` is started
 * by an MCP client with nobody present, so the key must be readable without a
 * human, so anyone who can read the process's environment can read it. No
 * design that starts unattended avoids that, and calling this "encrypted" is
 * only honest alongside saying so.
 */

/** Names are a path segment and a field, so they stay boring. */
const NAME = /^[a-z][a-z0-9-]{0,39}$/;
/**
 * The store module of an external MCP server's secrets: `mcp.<serverId>`. The
 * dot is what keeps it apart from a connector's module, which `NAME` allows no
 * dot in, so no connector id can ever be this and no server can read a
 * connector's credentials (or the reverse) by sharing an id.
 */
// Built from `NAME`, so a server id can never drift from what a connector id may be.
const MCP_MODULE = new RegExp(`^mcp\\.${NAME.source.slice(1)}`);
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const KEY_BYTES = 32;
const IV_BYTES = 12;
const SALT_BYTES = 16;
/**
 * Enough to make a weak key expensive to attack, cheap enough to start a server.
 *
 * `maxmem` is stated rather than left to default: scrypt at this cost needs
 * about 128 * N * r bytes — 32 MB with r = 8 — which is exactly Node's default
 * ceiling, so it fails on the boundary with a message about memory limits that
 * says nothing about why.
 */
const SCRYPT_COST = 1 << 15;
const SCRYPT_MAX_MEM = 64 * 1024 * 1024;
/** Short enough to be a typo, long enough not to be guessed at network speed. */
const MIN_KEY_LENGTH = 16;

/** How long a writer waits for another writer before giving up. */
const LOCK_TIMEOUT_MS = 5_000;
/** A lock this old is abandoned even if its holder's pid is alive (or was reused). */
const LOCK_STALE_MS = 30_000;
const LOCK_POLL_MS = 15;

/** Tunables for the write lock; tests shorten them, nothing else needs to. */
export interface SecretStoreOptions {
  readonly lockTimeoutMs?: number;
  readonly lockStaleMs?: number;
  /** Test seams: run at the two points where another process could interleave. */
  readonly hooks?: {
    /** After a lock was judged stale, before it is broken. */
    readonly staleJudged?: (lockPath: string) => void;
    /** Inside the critical section, before the write. */
    readonly locked?: (lockPath: string) => void;
  };
}

interface StoredFile {
  readonly version: 1;
  /** Per-file, so the same key on two machines derives two different keys. */
  readonly salt: string;
  readonly secrets: Record<string, Record<string, string>>;
}

export class SecretStore {
  readonly #path: string;
  readonly #passphrase: string;
  #key: Buffer;
  readonly #lockTimeoutMs: number;
  readonly #lockStaleMs: number;
  readonly #hooks: NonNullable<SecretStoreOptions["hooks"]>;
  #file: StoredFile;
  #stamp: string | undefined;

  private constructor(path: string, passphrase: string, key: Buffer, file: StoredFile, options: SecretStoreOptions) {
    this.#path = path;
    this.#passphrase = passphrase;
    this.#key = key;
    this.#file = file;
    // Unknown on purpose: the file may have changed between being read and
    // now, so the first read re-reads once rather than trusting a later stamp.
    this.#stamp = undefined;
    this.#lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
    this.#lockStaleMs = options.lockStaleMs ?? LOCK_STALE_MS;
    this.#hooks = options.hooks ?? {};
  }

  /**
   * Opens the store, creating it if it is not there.
   *
   * @throws when the key is missing or too short. A store that silently fell
   *   back to plaintext because a variable was unset would be the worst of
   *   both: the appearance of encryption and none of it.
   */
  static open(path: string, secretKey: string | undefined, options: SecretStoreOptions = {}): SecretStore {
    const key = (secretKey ?? "").trim();
    if (key === "") {
      throw new Error(
        "Set PONTIX_SECRET_KEY to use the credential store. Generate one with: openssl rand -hex 32",
      );
    }
    if (key.length < MIN_KEY_LENGTH) {
      throw new Error(
        `PONTIX_SECRET_KEY must be at least ${MIN_KEY_LENGTH} characters. Generate one with: openssl rand -hex 32`,
      );
    }

    const file = existsSync(path) ? read(path) : { version: 1 as const, salt: randomBytes(SALT_BYTES).toString("base64"), secrets: {} };
    return new SecretStore(path, key, deriveKey(key, file.salt), file, options);
  }

  /** Whether a store file exists at all, without needing the key to ask. */
  static exists(path: string): boolean {
    return existsSync(path);
  }

  /** The connectors that have anything stored, for reporting. */
  modules(): string[] {
    return [...new Set(Object.keys(this.#current().secrets).map((key) => split(key).module))].sort();
  }

  /**
   * The non-primary accounts a connector has anything stored for.
   *
   * The primary account is not listed: the store does not know which name is
   * the primary, only that it is the one stored without an account.
   */
  accountsFor(module: string): string[] {
    const accounts: string[] = [];
    for (const key of Object.keys(this.#current().secrets)) {
      const parts = split(key);
      if (parts.module === module && parts.account !== undefined && isAccountName(parts.account)) {
        accounts.push(parts.account);
      }
    }
    return accounts.sort();
  }

  /**
   * The field names stored for one connector — **names only**.
   *
   * The same rule the panel already follows for the environment file: whether
   * a password is set is useful, and the password is not.
   */
  fieldsFor(module: string, account?: string): string[] {
    return Object.keys(this.#current().secrets[slot(module, account)] ?? {}).sort();
  }

  /**
   * One value, or undefined.
   *
   * Returns undefined rather than throwing when a value will not decrypt: a
   * store written under a different key must leave a module unavailable with
   * its own diagnostic, not take the whole server down on the first read.
   */
  get(module: string, field: string, account?: string): string | undefined {
    const key = slot(module, account);
    const sealed = this.#current().secrets[key]?.[field];
    if (sealed === undefined) return undefined;
    try {
      return this.#open(sealed, key, field);
    } catch {
      return undefined;
    }
  }

  /** Writes one value, replacing what was there. */
  set(module: string, field: string, value: string, account?: string): void {
    if (!NAME.test(module) && !MCP_MODULE.test(module)) throw new Error(`"${module}" is not a module name.`);
    if (!FIELD.test(field)) throw new Error(`"${field}" is not a field name.`);
    if (account !== undefined) assertAccountName(account);

    const key = slot(module, account);
    this.#mutate((secrets) => ({
      ...secrets,
      [key]: { ...(secrets[key] ?? {}), [field]: this.#seal(value, key, field) },
    }));
  }

  /**
   * Forgets one value, or every value of one account when no field is named.
   *
   * Without an account it is the primary account that is forgotten; the
   * others are untouched.
   */
  forget(module: string, field?: string, account?: string): void {
    const key = slot(module, account);
    this.#mutate((current) => {
      const secrets = { ...current };
      if (field === undefined) {
        delete secrets[key];
      } else {
        const forModule = { ...(secrets[key] ?? {}) };
        delete forModule[field];
        if (Object.keys(forModule).length === 0) delete secrets[key];
        else secrets[key] = forModule;
      }
      return secrets;
    });
  }

  /**
   * Changes several fields of one account in a single locked write, deciding
   * from what is on disk at that moment.
   *
   * `decide` gets a reader for the account's current values and returns what to
   * set and what to forget. Both happen in the same write, so no other process
   * can read the half-way state. This is what keeps a token from outliving the
   * server URL it was captured for: changing the address and dropping the old
   * token are one step, not two (`planCredentialWrite` is the usual `decide`).
   * Nothing is written when `decide` throws.
   */
  update(
    module: string,
    account: string | undefined,
    decide: (read: (field: string) => string | undefined) => FieldChanges,
  ): FieldChanges {
    if (!NAME.test(module) && !MCP_MODULE.test(module)) throw new Error(`"${module}" is not a module name.`);
    if (account !== undefined) assertAccountName(account);
    const key = slot(module, account);
    let applied: FieldChanges = { set: {}, forget: [] };
    this.#mutate((secrets) => {
      const read = (field: string): string | undefined => {
        const sealed = secrets[key]?.[field];
        if (sealed === undefined) return undefined;
        try {
          return this.#open(sealed, key, field);
        } catch {
          return undefined;
        }
      };
      applied = decide(read);
      for (const field of Object.keys(applied.set)) {
        if (!FIELD.test(field)) throw new Error(`"${field}" is not a field name.`);
      }
      const fields = { ...(secrets[key] ?? {}) };
      for (const field of applied.forget) delete fields[field];
      for (const [field, value] of Object.entries(applied.set)) fields[field] = this.#seal(value, key, field);
      const next = { ...secrets };
      if (Object.keys(fields).length === 0) delete next[key];
      else next[key] = fields;
      return next;
    });
    return applied;
  }

  /**
   * Whether this key can read what is stored.
   *
   * Checked by trying one value, because the alternative — a stored checksum of
   * the key — would be a thing to steal. Vacuously true for an empty store,
   * which is correct: there is nothing a wrong key could fail to read.
   */
  readable(): boolean {
    for (const [key, fields] of Object.entries(this.#current().secrets)) {
      const [field, sealed] = Object.entries(fields)[0] ?? [];
      if (field === undefined || sealed === undefined) continue;
      try {
        this.#open(sealed, key, field);
        return true;
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * AES-256-GCM, with the module and field as additional authenticated data.
   *
   * That last part matters more than it looks: without it, somebody who can
   * write this file could move the ciphertext of one connector's password into
   * another's slot and have it decrypt cleanly. Binding each value to where it
   * lives makes that fail instead. Another account of the same connector is a
   * different location, so its AAD carries the account too (`module@account`).
   */
  #seal(value: string, module: string, field: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(`${module}:${field}`, "utf8"));
    const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  #open(sealed: string, module: string, field: string): string {
    const [iv, tag, body] = sealed.split(".");
    if (iv === undefined || tag === undefined || body === undefined) throw new Error("malformed");

    const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.from(`${module}:${field}`, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  }

  /**
   * One change applied to what is on disk now, not to what was loaded at `open`.
   *
   * The server, the panel and the CLI each keep their own instance of this file
   * for as long as they run, so a snapshot goes stale the moment another one
   * writes. Serializing the stale snapshot would silently drop that write. So:
   * take the lock, re-read, apply only this change, write, and adopt the result
   * as the new snapshot. Synchronous on purpose — every caller is — so the lock
   * waits with `Atomics.wait` rather than turning `set` into a promise.
   */
  #mutate(change: (secrets: StoredFile["secrets"]) => StoredFile["secrets"]): void {
    mkdirSync(dirname(this.#path), { recursive: true });
    const release = this.#lock();
    try {
      this.#hooks.locked?.(`${this.#path}.lock`);
      let base = this.#file;
      if (existsSync(this.#path)) {
        base = read(this.#path);
        // Two instances opened before the file existed each drew their own salt,
        // and the first to write won. Adopt the winner's, or what is sealed
        // here could never be read back.
        if (base.salt !== this.#file.salt) this.#key = deriveKey(this.#passphrase, base.salt);
      }
      this.#file = { ...base, secrets: change(base.secrets) };
      this.#write();
    } finally {
      release();
    }
  }

  /**
   * An exclusive lock file beside the store, taken with `wx` so exactly one
   * process creates it. Returns the release. A lock whose holder is gone, or
   * that is older than any write could take, is broken; anything else is waited
   * for, up to a bound.
   */
  #lock(): () => void {
    const lockPath = `${this.#path}.lock`;
    const deadline = Date.now() + this.#lockTimeoutMs;
    // Who holds the lock is whoever's token is in it: the pid says if the holder
    // is alive, the nonce says which of its acquisitions this is.
    const token = `${process.pid}:${randomBytes(8).toString("hex")}\n`;
    for (;;) {
      try {
        const handle = openSync(lockPath, "wx", 0o600);
        try {
          writeFileSync(handle, token);
        } catch (error: unknown) {
          // An empty lock nobody holds would block everyone until it went stale.
          closeSync(handle);
          try {
            unlinkSync(lockPath);
          } catch {
            /* nothing more to undo */
          }
          throw error;
        }
        closeSync(handle);
        return () => {
          // Only our own lock: after a stale break it may be somebody else's now.
          try {
            if (readFileSync(lockPath, "utf8") === token) unlinkSync(lockPath);
          } catch {
            /* gone already */
          }
        };
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }

      const stale = staleLock(lockPath, this.#lockStaleMs);
      if (stale !== undefined) {
        this.#hooks.staleJudged?.(lockPath);
        breakStale(lockPath, stale);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out after ${this.#lockTimeoutMs} ms waiting for ${lockPath}, held by another process. ` +
            "If no pontix process is running, delete that file.",
        );
      }
      // Blocks this thread for up to lockTimeoutMs in total. Acceptable for a
      // rare write on a local file, and the price of keeping set/forget sync.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }

  /** Written aside and renamed, 0600, so a reader never sees half a file. */
  #write(): void {
    mkdirSync(dirname(this.#path), { recursive: true });
    const staging = join(dirname(this.#path), `.${process.pid}.secrets.tmp`);
    writeFileSync(staging, `${JSON.stringify(this.#file, null, 2)}\n`, { mode: 0o600 });
    renameSync(staging, this.#path);
    chmodSync(this.#path, 0o600);
    this.#stamp = stampOf(this.#path);
  }

  /**
   * The snapshot, re-read first when the file changed on disk.
   *
   * A long-lived process (the panel, `pontix serve`) opens the store once, but
   * other processes write it: `pontix login` run by the panel's Connect, or a
   * terminal. Without this the panel showed a freshly connected account as
   * not set until it was restarted. Writes are a rename, so a changed file is
   * a whole new one and a stamp of inode, size and mtime catches it for the
   * price of one `stat`. A file that will not read keeps the last snapshot.
   */
  #current(): StoredFile {
    const now = stampOf(this.#path);
    if (now === undefined || now === this.#stamp) return this.#file;
    try {
      const fresh = read(this.#path);
      if (fresh.salt !== this.#file.salt) this.#key = deriveKey(this.#passphrase, fresh.salt);
      this.#file = fresh;
      this.#stamp = now;
    } catch {
      /* keep what was read last */
    }
    return this.#file;
  }
}

/** The key a module's values live under: the bare name for the primary account. */
function slot(module: string, account: string | undefined): string {
  // Every path that builds a key checks the name, reads included: an unchecked
  // `a@b` would otherwise be read as the module `a`'s account `b`.
  if (account !== undefined) assertAccountName(account);
  return account === undefined ? module : `${module}@${account}`;
}

function split(key: string): { module: string; account: string | undefined } {
  const at = key.indexOf("@");
  return at === -1 ? { module: key, account: undefined } : { module: key.slice(0, at), account: key.slice(at + 1) };
}

function deriveKey(passphrase: string, salt: string): Buffer {
  return scryptSync(passphrase, Buffer.from(salt, "base64"), KEY_BYTES, {
    N: SCRYPT_COST,
    maxmem: SCRYPT_MAX_MEM,
  });
}

/**
 * An empty or unparsable lock is older than this when nobody holds it: a holder
 * writes its token straight after creating the file, so a lock that stays
 * without one is a crash between those two steps. Far shorter than the general
 * staleness, which has to cover a live holder in a slow write.
 */
const EMPTY_LOCK_STALE_MS = 2_000;

/** The content of a lock judged abandoned, or undefined when it is held or gone. */
function staleLock(lockPath: string, staleMs: number): string | undefined {
  let content: string;
  let modified: number;
  try {
    content = readFileSync(lockPath, "utf8");
    modified = statSync(lockPath).mtimeMs;
  } catch {
    return undefined; // released in between: the next open wins
  }
  const age = Date.now() - modified;

  const pid = Number.parseInt(content, 10);
  if (!Number.isInteger(pid) || pid <= 0) {
    // Created but not yet written to, or garbage. The holder is a moment away
    // until it has been long enough that it is not coming.
    return age > Math.min(staleMs, EMPTY_LOCK_STALE_MS) ? content : undefined;
  }
  if (age > staleMs) return content;
  try {
    process.kill(pid, 0);
    return undefined;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? undefined : content;
  }
}

/**
 * Removes the lock that was judged stale, once, whoever else is trying.
 *
 * Unlinking by path would let two waiters both "break" it, the second deleting
 * the fresh lock the first had just taken. A rename moves exactly one file to a
 * name only this caller knows: the loser gets ENOENT and simply retries. If what
 * was moved is not the content that was judged, a live lock was swapped in
 * between and has to go back.
 *
 * Putting it back is where a live holder can be wronged, so the aside copy is
 * deleted only once there is nothing left to restore:
 * - `link` refuses to overwrite, so EEXIST means a third writer took the path in
 *   those microseconds. That lock is live and the moved holder is the loser
 *   (its release then finds a foreign token and does nothing): the one window
 *   this cannot close.
 * - Any other failure (hard links unsupported: EPERM, ENOTSUP, EXDEV) falls
 *   back to `rename`, which does overwrite, so it only runs when the path looks
 *   free. The `existsSync` check races with a third writer, but that is the
 *   same window as above, now a few microseconds wider.
 * - If neither works the aside copy stays and this throws, naming it: a loud
 *   failure that keeps the holder's token beats a silently destroyed lock.
 */
function breakStale(lockPath: string, judged: string): void {
  const aside = `${lockPath}.stale-${randomBytes(8).toString("hex")}`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return; // another breaker, or the holder's release, got there first
  }

  let swapped: boolean;
  try {
    swapped = readFileSync(aside, "utf8") !== judged;
  } catch {
    swapped = false; // unreadable: it was ours to discard
  }
  if (swapped) {
    try {
      linkSync(aside, lockPath);
    } catch (linkError: unknown) {
      // EEXIST, or the path is occupied for any other reason: retaken, see above.
      if ((linkError as NodeJS.ErrnoException).code !== "EEXIST" && !existsSync(lockPath)) {
        try {
          renameSync(aside, lockPath);
          return; // restored by the move; nothing left to delete
        } catch (renameError: unknown) {
          throw new Error(
            `Could not put back the live lock at ${lockPath}: it was moved aside to ${aside} and neither a ` +
              `hard link (${(linkError as Error).message}) nor a rename (${(renameError as Error).message}) ` +
              "could restore it. Another pontix process may be mid-write; once none is running, delete both files.",
          );
        }
      }
    }
  }
  try {
    unlinkSync(aside);
  } catch {
    /* already gone */
  }
}

/** Identifies one version of the store file; undefined when there is none. */
function stampOf(path: string): string | undefined {
  try {
    const stat = statSync(path);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
}

function read(path: string): StoredFile {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<StoredFile>;
  if (parsed.version !== 1 || typeof parsed.salt !== "string") {
    throw new Error(`${path} is not a pontix credential store.`);
  }
  return { version: 1, salt: parsed.salt, secrets: parsed.secrets ?? {} };
}

/**
 * The key, from wherever it was configured.
 *
 * A file rather than a variable is the better place for it once more than one
 * process needs it: `pontix serve` is spawned by an MCP client and the panel
 * is started by hand, so a variable means the same 64 characters written into
 * two configurations — and the failure when they drift apart is a store that
 * saves correctly and cannot be read back.
 *
 * @throws when both are given and disagree. Silently preferring one would
 *   resolve, at random, exactly the mistake this exists to remove.
 * @throws when the key file sits beside the store it opens. A key in the
 *   directory that gets backed up with `secrets.json` protects nothing, and
 *   that is the one claim this whole design rests on — so it is enforced
 *   rather than documented.
 */
export function resolveSecretKey(source: {
  readonly key?: string | undefined;
  readonly keyFile?: string | undefined;
  readonly secretsPath?: string | undefined;
  /**
   * Used only when neither `key` nor `keyFile` is given and the file exists, so
   * a plain terminal finds the key the READMEs tell people to create without
   * exporting anything. Never overrides an explicit choice.
   */
  readonly defaultKeyFile?: string | undefined;
}): string | undefined {
  const direct = (source.key ?? "").trim();
  const explicit = source.keyFile !== undefined && source.keyFile !== "";
  if (explicit) return readKeyFile(source.keyFile as string, direct, source.secretsPath);

  if (direct === "" && source.defaultKeyFile !== undefined && existsSync(source.defaultKeyFile)) {
    // Nobody asked for this file, so it must never make a command fail: one
    // that is unreadable, empty or beside the store is passed over, as if it
    // were not there. (A file somebody named gets the strict rules above.)
    try {
      return readKeyFile(source.defaultKeyFile, direct, source.secretsPath);
    } catch (error) {
      process.stderr.write(
        `Ignoring the default key file: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return undefined;
    }
  }
  return direct === "" ? undefined : direct;
}

function readKeyFile(keyFile: string, direct: string, secretsPath: string | undefined): string {
  if (secretsPath !== undefined && resolve(dirname(keyFile)) === resolve(dirname(secretsPath))) {
    throw new Error(
      `The key file ${keyFile} is in the same directory as the credential store it opens. ` +
        "Keep it somewhere that is not backed up alongside them.",
    );
  }

  let fromFile: string;
  try {
    fromFile = readFileSync(keyFile, "utf8").trim();
  } catch {
    throw new Error(`Cannot read the key file ${keyFile}.`);
  }
  if (fromFile === "") throw new Error(`The key file ${keyFile} is empty.`);

  if (direct !== "" && direct !== fromFile) {
    throw new Error(
      `PONTIX_SECRET_KEY and ${keyFile} hold different keys. ` +
        "Remove one: whichever wins, the other set of stored credentials becomes unreadable.",
    );
  }
  return fromFile;
}

/** Where the key file is looked for when none is named. */
export function defaultKeyFilePath(home: string): string {
  return join(home, ".config", "pontix.key");
}

/** Where the store lives unless told otherwise. */
export function defaultSecretsPath(home: string): string {
  return join(home, ".config", "pontix", "secrets.json");
}

/** Constant-time, for anything comparing a key rather than using it. */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
