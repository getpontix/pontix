import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * The panel owner's account: one username and one password, kept as a salted
 * scrypt hash in a file beside the panel config.
 *
 * It exists so a new install needs no environment file before the first screen.
 * The file is the only thing that says who may sign in, so the rules here are
 * about not lying: an unreadable or tampered file is never reported as "no
 * account" (which will later mean "anyone may claim this panel"), a half-written
 * file is never visible, and the password itself is never stored or put in an
 * error.
 */

export interface ScryptParams {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keylen: number;
}

export interface OwnerRecord {
  readonly version: 1;
  readonly username: string;
  /** Hex. */
  readonly salt: string;
  /** Hex, `scrypt.keylen` bytes. */
  readonly hash: string;
  readonly scrypt: ScryptParams;
  readonly createdAt: string;
}

export const OWNER_FILE = "owner.json";

/** Where the account lives for a given panel config: beside it, like the other state files. */
export function ownerAccountPath(configPath: string): string {
  return join(dirname(configPath), OWNER_FILE);
}

const USERNAME_MAX = 64;
const PASSWORD_MIN = 12;
/** Bounds the work an attacker-chosen password can cost, not what a person types. */
const PASSWORD_MAX = 1024;

const DEFAULT_PARAMS: ScryptParams = { N: 16384, r: 8, p: 1, keylen: 64 };

/**
 * What a stored file may ask scrypt to do. The file is trusted only as far as
 * its owner is, but a tampered or corrupted one must not be able to make a login
 * allocate gigabytes, so the memory (128 * N * r) and the cost are capped, and
 * the floor stops a rewritten file from quietly weakening the hash.
 */
const N_MIN = 2 ** 14;
const N_MAX = 2 ** 17;
const R_MAX = 16;
const P_MAX = 4;
const KEYLEN_MIN = 32;
const KEYLEN_MAX = 128;
const MEMORY_CAP = 128 * 1024 * 1024;
const SALT_MIN = 16;
const SALT_MAX = 64;
/** A real record is a few hundred bytes; anything near this is not one. */
const FILE_MAX = 4096;

export type UsernameError = "username_empty" | "username_too_long" | "username_invalid_characters";
export type PasswordError = "password_too_short" | "password_too_long";
export type ValidationError = UsernameError | PasswordError;

/** The name as stored: trimmed, so an invisible trailing space does not become a second identity. */
export function validateUsername(raw: string): { ok: true; username: string } | { ok: false; error: UsernameError } {
  const username = raw.trim();
  if (username.length === 0) return { ok: false, error: "username_empty" };
  if (username.length > USERNAME_MAX) return { ok: false, error: "username_too_long" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(username)) {
    return { ok: false, error: "username_invalid_characters" };
  }
  return { ok: true, username };
}

/**
 * Two spellings of a name are the same name when they differ only in case or
 * in a compatibility form (a full-width letter, a ligature). Otherwise "Ana" and
 * "ana" would be two accounts to a person and one to nobody.
 */
export function usernameKey(username: string): string {
  return username.trim().normalize("NFKC").toLowerCase();
}

/**
 * Normalised (NFKC) so the same typed password hashes the same on every
 * keyboard and OS, but NOT trimmed, unlike the environment passphrase: a
 * password may legitimately start or end with a space, and silently dropping it
 * would shrink what the owner chose. The cost is that a pasted trailing space
 * counts, which the sign-in screen can say.
 */
export function normalisePassword(raw: string): string {
  return raw.normalize("NFKC");
}

export function validatePassword(raw: string): PasswordError | undefined {
  // Length is measured after normalisation, in the form that is hashed.
  const length = normalisePassword(raw).length;
  if (length < PASSWORD_MIN) return "password_too_short";
  if (length > PASSWORD_MAX) return "password_too_long";
  return undefined;
}

export type OwnerRead =
  | { readonly state: "absent" }
  | { readonly state: "valid"; readonly record: OwnerRecord; readonly fingerprint: string }
  /** Present but not usable. Callers must treat this as locked, never as absent. */
  | { readonly state: "invalid"; readonly reason: string };

export type CreateResult =
  | { readonly ok: true; readonly record: OwnerRecord }
  | { readonly ok: false; readonly error: "already_exists" | ValidationError };

export type ReplaceResult =
  | { readonly ok: true; readonly record: OwnerRecord }
  | { readonly ok: false; readonly error: "no_account" | "unreadable" | ValidationError };

interface Identity {
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

export class OwnerAccountStore {
  readonly path: string;
  #cached: { readonly identity: Identity; readonly read: OwnerRead } | undefined;

  constructor(path: string) {
    this.path = path;
  }

  /**
   * The account as it is on disk now. Another process (the password-reset CLI)
   * may rewrite the file while the panel runs, so this stats the file on each
   * call and re-reads only when its identity changed. A rename gives a new
   * inode, and mtime/ctime in nanoseconds cover an in-place rewrite and inode
   * reuse after a delete.
   */
  read(): OwnerRead {
    let identity: Identity;
    try {
      const stats = statSync(this.path, { bigint: true });
      if (!stats.isFile()) return { state: "invalid", reason: "not a regular file" };
      identity = { ino: stats.ino, size: stats.size, mtimeNs: stats.mtimeNs, ctimeNs: stats.ctimeNs };
    } catch (error) {
      this.#cached = undefined;
      // Only a missing file is "absent". Permission trouble, a loop, a file
      // that is a directory: all of those are a file we cannot vouch for.
      if (!isCode(error, "ENOENT")) return { state: "invalid", reason: "unreadable" };
      // ENOENT from `stat` also means a symlink whose target is gone. That is
      // somebody's file, not an empty slot, so ask about the name itself.
      try {
        lstatSync(this.path);
        return { state: "invalid", reason: "dangling symlink" };
      } catch (inner) {
        return isCode(inner, "ENOENT") ? { state: "absent" } : { state: "invalid", reason: "unreadable" };
      }
    }
    const cached = this.#cached;
    if (cached !== undefined && sameIdentity(cached.identity, identity)) return cached.read;
    const parsed = this.#parse(identity);
    // Only an answer derived from bytes actually read is remembered. A transient
    // fault (EMFILE, EIO, a file replaced mid-read) says nothing about the file,
    // and caching it would lock the owner out until restart.
    this.#cached = parsed.cacheable ? { identity, read: parsed.read } : undefined;
    return parsed.read;
  }

  #parse(identity: Identity): { readonly read: OwnerRead; readonly cacheable: boolean } {
    const content = (read: OwnerRead): { read: OwnerRead; cacheable: true } => ({ read, cacheable: true });
    const transient = (reason: string): { read: OwnerRead; cacheable: false } => ({
      read: { state: "invalid", reason },
      cacheable: false,
    });
    if (identity.size > BigInt(FILE_MAX)) return content({ state: "invalid", reason: "too large" });
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      // Vanished between stat and read, or the read itself failed: the next
      // call looks again.
      return transient(isCode(error, "ENOENT") ? "changed while reading" : "unreadable");
    }
    if (text.length > FILE_MAX) return content({ state: "invalid", reason: "too large" });
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return content({ state: "invalid", reason: "not valid JSON" });
    }
    const record = parseRecord(value);
    if (typeof record === "string") return content({ state: "invalid", reason: record });
    return content({ state: "valid", record, fingerprint: fingerprintOf(record) });
  }

  /**
   * Makes the account, once. The record is written to a private temp file and
   * then hard-linked to the final name: `link` fails with EEXIST if the name is
   * taken, so of two simultaneous creates exactly one wins, and the final name
   * only ever points at a complete file. (`rename` would overwrite; `wx` on the
   * final name would be visible half-written.)
   */
  async create(rawUsername: string, rawPassword: string): Promise<CreateResult> {
    const name = validateUsername(rawUsername);
    if (!name.ok) return name;
    const invalid = validatePassword(rawPassword);
    if (invalid !== undefined) return { ok: false, error: invalid };

    const record = await hashRecord(name.username, rawPassword);
    mkdirSync(dirname(this.path), { recursive: true });
    const staging = this.#stagingPath();
    try {
      writeDurably(staging, serialise(record));
      try {
        linkSync(staging, this.path);
      } catch (error) {
        if (isCode(error, "EEXIST")) return { ok: false, error: "already_exists" };
        throw error;
      }
      syncDirectory(dirname(this.path));
    } finally {
      // Always: on success the final name keeps the bytes, on failure nothing
      // is left that could be mistaken for state.
      rmSync(staging, { force: true });
    }
    this.#cached = undefined;
    return { ok: true, record };
  }

  /** Changes the password, keeping the username, with a new salt. Atomic: readers see the old file or the new one. */
  async replacePassword(rawPassword: string): Promise<ReplaceResult> {
    const invalid = validatePassword(rawPassword);
    if (invalid !== undefined) return { ok: false, error: invalid };
    const current = this.read();
    if (current.state === "absent") return { ok: false, error: "no_account" };
    if (current.state === "invalid") return { ok: false, error: "unreadable" };

    const record = await hashRecord(current.record.username, rawPassword, current.record.createdAt);
    const staging = this.#stagingPath();
    try {
      writeDurably(staging, serialise(record));
      renameSync(staging, this.path);
      syncDirectory(dirname(this.path));
    } catch (error) {
      rmSync(staging, { force: true });
      throw error;
    }
    this.#cached = undefined;
    return { ok: true, record };
  }

  #stagingPath(): string {
    return join(dirname(this.path), `.${basename(this.path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  }
}

/**
 * The same scrypt work whatever the outcome, so a wrong username and a wrong
 * password cost the same time. The username is compared as digests of the
 * normalised names: constant-time and independent of their lengths.
 */
export async function checkCredentials(
  record: OwnerRecord,
  username: string,
  password: string,
): Promise<boolean> {
  const digest = (value: string): Buffer => createHash("sha256").update(value).digest();
  const sameUser = timingSafeEqual(digest(usernameKey(username)), digest(usernameKey(record.username)));
  const candidate = await derive(normalisePassword(password), Buffer.from(record.salt, "hex"), record.scrypt);
  const stored = Buffer.from(record.hash, "hex");
  const samePassword = candidate.length === stored.length && timingSafeEqual(candidate, stored);
  return sameUser && samePassword;
}

async function hashRecord(username: string, password: string, createdAt?: string): Promise<OwnerRecord> {
  const salt = randomBytes(16);
  const hash = await derive(normalisePassword(password), salt, DEFAULT_PARAMS);
  return {
    version: 1,
    username,
    salt: salt.toString("hex"),
    hash: hash.toString("hex"),
    scrypt: { ...DEFAULT_PARAMS },
    createdAt: createdAt ?? new Date().toISOString(),
  };
}

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Async so a login does not hold the event loop for the length of a hash.
    // `maxmem` is not the policy: `parseRecord` already refuses anything over
    // MEMORY_CAP (128 * N * r). Node's own check wants slack above 128 * N * r
    // and would throw at exactly the cap, so this is that slack, not a limit.
    scrypt(password, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: MEMORY_CAP * 2 }, (error, key) =>
      error === null ? resolve(key) : reject(error),
    );
  });
}

/**
 * Written and flushed before it is linked or renamed into place. Without the
 * flush a power loss can leave the final name pointing at an empty file, which
 * reads as a corrupt account and locks the owner out.
 */
function writeDurably(path: string, text: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    // Loops until every byte is written; a bare `writeSync` may stop short on a full disk.
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Makes the new directory entry durable too. Best effort: some platforms refuse to open or sync a directory. */
function syncDirectory(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Nothing more can be asked of this platform.
  }
}

function serialise(record: OwnerRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

/**
 * Binds a session to this exact credential. Any change to the stored hash,
 * salt or name changes it, so cookies signed under the old record stop
 * validating without a restart.
 */
function fingerprintOf(record: OwnerRecord): string {
  return createHash("sha256")
    .update(JSON.stringify([record.version, record.username, record.salt, record.hash, record.scrypt]))
    .digest("hex");
}

function parseRecord(value: unknown): OwnerRecord | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "not an object";
  const raw = value as Record<string, unknown>;
  if (raw["version"] !== 1) return "unsupported version";
  const username = raw["username"];
  if (typeof username !== "string") return "bad username";
  const checked = validateUsername(username);
  if (!checked.ok || checked.username !== username) return "bad username";
  const params = raw["scrypt"];
  if (typeof params !== "object" || params === null) return "bad scrypt parameters";
  const { N, r, p, keylen } = params as Record<string, unknown>;
  if (!isInt(N) || !isInt(r) || !isInt(p) || !isInt(keylen)) return "bad scrypt parameters";
  if (N < N_MIN || N > N_MAX || (N & (N - 1)) !== 0) return "scrypt N out of bounds";
  if (r < 1 || r > R_MAX || p < 1 || p > P_MAX) return "scrypt r/p out of bounds";
  if (keylen < KEYLEN_MIN || keylen > KEYLEN_MAX) return "scrypt keylen out of bounds";
  if (128 * N * r > MEMORY_CAP) return "scrypt memory out of bounds";
  const salt = raw["salt"];
  const hash = raw["hash"];
  if (!isHex(salt) || salt.length < SALT_MIN * 2 || salt.length > SALT_MAX * 2) return "bad salt";
  if (!isHex(hash) || hash.length !== keylen * 2) return "bad hash";
  const createdAt = raw["createdAt"];
  if (typeof createdAt !== "string" || createdAt.length === 0 || createdAt.length > 64) return "bad createdAt";
  return { version: 1, username, salt, hash, scrypt: { N, r, p, keylen }, createdAt };
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isHex(value: unknown): value is string {
  return typeof value === "string" && value.length % 2 === 0 && /^[0-9a-f]+$/.test(value);
}

function sameIdentity(a: Identity, b: Identity): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}
