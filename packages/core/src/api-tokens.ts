import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { withFileLock, type FileLockOptions } from "./file-lock.js";
import { parseApiTokenScope, type ApiTokenScope } from "./api-token-scope.js";

/**
 * Tokens for the REST API, kept in `api-tokens.json` beside `panel.json`.
 *
 * Their own file, not a key of the panel's: the secret behind a token is shown
 * once and only its SHA-256 is stored, and a file that holds nothing a thief
 * could replay is still better kept away from the one the panel rewrites on
 * every switch. The CLI creates a token and the panel will list and revoke
 * them, so both read and write it through this module. Like `panel.json`, it is
 * rewritten whole, aside and renamed. Unlike it, a change also holds a lock file
 * across its read and its rename, because two processes do change it: a create
 * that read the file before a revoke landed would otherwise write the revoked
 * token back.
 *
 * A fast hash is enough: the secret is 256 random bits, so there is nothing to
 * guess and nothing for a slow hash to slow down.
 */

/** What a secret starts with, so one found in a log or a repository can be recognised. */
export const API_TOKEN_PREFIX = "pontix_";
const SECRET_BYTES = 32;
/** `pontix_` and 32 random bytes as base64url (43 characters): the only shape a secret has. */
const SECRET_SHAPE = /^pontix_[A-Za-z0-9_-]{43}$/;
const ID_BYTES = 6;
const NAME_MAX = 80;

/** A token as it is listed: everything but the hash. */
export interface ApiTokenInfo {
  readonly id: string;
  readonly name: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601. Absent: it does not expire. */
  readonly expiresAt?: string;
  readonly scope: ApiTokenScope;
}

export interface ApiTokenProblem {
  /** Where in the file, e.g. `tokens[2]`. Never carries a value from it. */
  readonly path: string;
  readonly reason: string;
}

/** What the file holds right now. `unreadable` means no token is valid and nothing may be written. */
export type ApiTokenFile =
  | { readonly state: "ok"; readonly tokens: readonly StoredToken[]; readonly problems: readonly ApiTokenProblem[] }
  | { readonly state: "unreadable"; readonly reason: string };

interface StoredToken extends ApiTokenInfo {
  readonly hash: string;
}

/** Thrown by a change when the file is there and cannot be understood: it is never replaced silently. */
export class ApiTokensUnreadableError extends Error {
  /** The bare cause (`EACCES`, `not valid JSON`), for a caller that puts it in its own sentence. */
  readonly reason: string;

  constructor(path: string, reason: string) {
    super(`${path} cannot be read (${reason}); not rewriting it. Fix or remove the file and try again.`);
    this.name = "ApiTokensUnreadableError";
    this.reason = reason;
  }
}

/** Where the tokens live: `PONTIX_API_TOKENS_FILE`, else beside `panel.json`, wherever that is. */
export function defaultApiTokensPath(env: NodeJS.ProcessEnv, home: string): string {
  const explicit = env["PONTIX_API_TOKENS_FILE"]?.trim() ?? "";
  if (explicit !== "") return explicit;
  const panel = env["PONTIX_PANEL_CONFIG"]?.trim() ?? "";
  return join(panel !== "" ? dirname(panel) : join(home, ".config", "pontix"), "api-tokens.json");
}

/** The SHA-256 of a secret, as hex. */
export function hashApiToken(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export interface CreateApiToken {
  readonly name: string;
  readonly scope: ApiTokenScope;
  readonly expiresAt?: Date;
}

export interface ApiTokenStoreOptions {
  /** For a test. */
  readonly now?: () => number;
  /** How long a change waits for another process, and when it presumes a lock abandoned. */
  readonly lock?: FileLockOptions;
}

export class ApiTokenStore {
  readonly #path: string;
  readonly #now: () => number;
  readonly #lock: FileLockOptions;
  /** What was parsed and the file's identity at the time, so an unchanged file is not read again per request. */
  #cached: { readonly key: string; readonly file: ApiTokenFile } | undefined;

  constructor(path: string, options: ApiTokenStoreOptions = {}) {
    this.#path = path;
    this.#now = options.now ?? Date.now;
    this.#lock = options.lock ?? {};
  }

  get path(): string {
    return this.#path;
  }

  /** The file as it is now, re-read only when it changed. Never throws. */
  read(): ApiTokenFile {
    const key = fileKey(this.#path);
    if (this.#cached?.key === key) return this.#cached.file;
    const file = readTokenFile(this.#path);
    // A failed read is not remembered: whatever made it fail (a mode, a
    // half-restored file) may be fixed without the file's contents changing.
    this.#cached = file.state === "ok" ? { key, file } : undefined;
    return file;
  }

  /**
   * Makes a token. The secret is in the result and nowhere else: the file gets
   * its hash.
   *
   * @throws ApiTokensUnreadableError when the file exists and cannot be parsed.
   * @throws FileLockTimeoutError when another process keeps the file locked.
   */
  create(input: CreateApiToken): { readonly secret: string; readonly token: ApiTokenInfo } {
    const name = input.name.trim();
    if (name === "" || name.length > NAME_MAX) throw new Error(`A token name is 1 to ${NAME_MAX} characters.`);
    // Checked here as well as when read, so what is written is what will be understood.
    const scope = parseApiTokenScope(input.scope);
    if (typeof scope === "string") throw new Error(`The token's ${scope}.`);
    if (scope.modules !== "*" && Object.keys(scope.modules).length === 0) throw new Error("A token needs at least one module.");
    const secret = `${API_TOKEN_PREFIX}${randomBytes(SECRET_BYTES).toString("base64url")}`;
    return this.#change((raw) => {
      const taken = new Set(raw.flatMap((entry) => (isRecord(entry) && typeof entry["id"] === "string" ? [entry["id"]] : [])));
      let id = randomBytes(ID_BYTES).toString("hex");
      while (taken.has(id)) id = randomBytes(ID_BYTES).toString("hex");

      const token: ApiTokenInfo = {
        id,
        name,
        createdAt: new Date(this.#now()).toISOString(),
        ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt.toISOString() }),
        scope,
      };
      return { tokens: [...raw, { ...token, hash: hashApiToken(secret) }], result: { secret, token } };
    });
  }

  /** The tokens, newest last, without their hashes. Expired ones are listed: revoking them is still the owner's call. */
  list(): readonly ApiTokenInfo[] {
    const file = this.read();
    if (file.state !== "ok") return [];
    return file.tokens.map(({ hash: _hash, ...info }) => info);
  }

  /**
   * Entries the file has that were not understood, each ignored (so no token
   * for it is valid) and kept as they are when the file is rewritten. For the
   * place that lists tokens to say so instead of letting one just not be there.
   */
  problems(): readonly ApiTokenProblem[] {
    const file = this.read();
    return file.state === "ok" ? file.problems : [];
  }

  /** Whether the file can be read, for a caller that has to tell "no tokens" from "no readable file". */
  problem(): string | undefined {
    const file = this.read();
    return file.state === "unreadable" ? file.reason : undefined;
  }

  /**
   * Removes a token. False when there is none by that id. An entry that did not
   * parse is kept as it is.
   *
   * @throws ApiTokensUnreadableError when the file exists and cannot be parsed.
   * @throws FileLockTimeoutError when another process keeps the file locked.
   */
  revoke(id: string): boolean {
    return this.#change((raw) => {
      const kept = raw.filter((entry) => !(isRecord(entry) && entry["id"] === id));
      return kept.length === raw.length ? { result: false } : { tokens: kept, result: true };
    });
  }

  /**
   * The token a secret belongs to, or nothing: unknown, malformed, expired, or
   * the file cannot be read. Compares every stored hash in constant time, so
   * how long it took says nothing about which entry came close.
   */
  verify(secret: string): ApiTokenInfo | undefined {
    if (!SECRET_SHAPE.test(secret)) return undefined;
    const file = this.read();
    if (file.state !== "ok") return undefined;
    const offered = Buffer.from(hashApiToken(secret), "hex");
    let found: StoredToken | undefined;
    for (const token of file.tokens) {
      const stored = Buffer.from(token.hash, "hex");
      if (stored.length === offered.length && timingSafeEqual(stored, offered)) found = token;
    }
    if (found === undefined) return undefined;
    if (found.expiresAt !== undefined && Date.parse(found.expiresAt) <= this.#now()) return undefined;
    const { hash: _hash, ...info } = found;
    return info;
  }

  /**
   * A change: under the lock, read what is there now, let `change` say what it
   * becomes, and write that. No `tokens` in its answer means nothing to write.
   * If the lock cannot be had, nothing was read and nothing is written.
   */
  #change<T>(change: (raw: unknown[]) => { readonly tokens?: readonly unknown[]; readonly result: T }): T {
    mkdirSync(dirname(this.#path), { recursive: true });
    return withFileLock(
      `${this.#path}.lock`,
      () => {
        const { tokens, result } = change(this.#rawForChange());
        if (tokens !== undefined) this.#write(tokens);
        return result;
      },
      this.#lock,
    );
  }

  /** Every entry as the file has it, parsed or not, for a change that must not lose what it did not touch. */
  #rawForChange(): unknown[] {
    const text = readIfPresent(this.#path);
    if (text === undefined) return [];
    const file = parseTokenFile(text);
    if (file.state === "unreadable") throw new ApiTokensUnreadableError(this.#path, file.reason);
    return (JSON.parse(text) as { tokens: unknown[] }).tokens;
  }

  #write(tokens: readonly unknown[]): void {
    const staging = join(dirname(this.#path), `.${basename(this.#path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      // 0600: a hash cannot be replayed, but the names and scopes say what is connected to what.
      writeFileSync(staging, `${JSON.stringify({ version: 1, tokens }, null, 2)}\n`, { mode: 0o600 });
      keepOwner(staging, this.#path);
      renameSync(staging, this.#path);
      chmodSync(this.#path, 0o600);
    } catch (error) {
      rmSync(staging, { force: true });
      throw error;
    }
    this.#cached = undefined;
  }
}

/**
 * A change made as root (`docker exec`) must not leave a file the panel's user
 * cannot read: the new file takes the owner of the old one, or of the folder.
 * Best effort: anything that is not root cannot give a file away anyway.
 */
function keepOwner(staging: string, path: string): void {
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return;
  try {
    const reference = statOrUndefined(path) ?? statSync(dirname(path));
    chownSync(staging, reference.uid, reference.gid);
  } catch {
    // The file is still private to whoever wrote it, which is the safe side.
  }
}

function statOrUndefined(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

/** Changes whenever the file is replaced or rewritten, and costs one `stat`. */
function fileKey(path: string): string {
  try {
    const info = statSync(path, { bigint: true });
    // ctime too: a chmod changes it and nothing else, and decides whether the file can be read.
    return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  } catch {
    return "absent";
  }
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    // Present and not readable: reported by the caller as such, never as an empty file.
    throw new ApiTokensUnreadableError(path, (error as NodeJS.ErrnoException).code ?? "unreadable");
  }
}

function readTokenFile(path: string): ApiTokenFile {
  let text: string | undefined;
  try {
    text = readIfPresent(path);
  } catch (error) {
    return { state: "unreadable", reason: error instanceof ApiTokensUnreadableError ? error.reason : "unreadable" };
  }
  return text === undefined ? { state: "ok", tokens: [], problems: [] } : parseTokenFile(text);
}

/** The file's tokens. Whole-file damage fails closed; one bad entry is only that entry's loss. */
export function parseTokenFile(text: string): ApiTokenFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: "unreadable", reason: "not valid JSON" };
  }
  if (!isRecord(value) || !Array.isArray(value["tokens"])) return { state: "unreadable", reason: "no list of tokens" };

  const tokens: StoredToken[] = [];
  const problems: ApiTokenProblem[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value["tokens"].entries()) {
    const parsed = parseEntry(entry);
    if (typeof parsed === "string") {
      problems.push({ path: `tokens[${index}]`, reason: `${parsed}, so it is ignored` });
    } else if (seen.has(parsed.id)) {
      problems.push({ path: `tokens[${index}]`, reason: "repeats an id, so it is ignored" });
    } else {
      seen.add(parsed.id);
      tokens.push(parsed);
    }
  }
  return { state: "ok", tokens, problems };
}

function parseEntry(entry: unknown): StoredToken | string {
  if (!isRecord(entry)) return "is not an object";
  const { id, name, hash, createdAt, expiresAt, scope } = entry;
  if (typeof id !== "string" || id === "") return "has no id";
  if (typeof name !== "string") return "has no name";
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return "has no valid hash";
  if (typeof createdAt !== "string") return "has no creation date";
  // A date that does not parse must not read as "never expires".
  if (expiresAt !== undefined && (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt)))) return "has an expiry that is not a date";
  const parsedScope = parseApiTokenScope(scope);
  if (typeof parsedScope === "string") return parsedScope;
  return { id, name, hash, createdAt, ...(expiresAt === undefined ? {} : { expiresAt: expiresAt as string }), scope: parsedScope };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
