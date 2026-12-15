import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Logger } from "@pontix/core";
import { OwnerAccountStore, type OwnerRead, checkCredentials, validatePassword } from "./owner-account.js";

/**
 * The panel's own front door.
 *
 * On a machine reachable from a network this is the only thing between the
 * network and someone's supermarket account, so it is built for that case from
 * the start rather than retrofitted: a scrypt-hashed passphrase, a signed
 * session cookie, and a delay that makes guessing expensive.
 */
export interface Session {
  readonly cookie: string;
  readonly expiresAt: number;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** Long enough to make a remote guessing loop useless, short enough not to annoy. */
const WRONG_PASSPHRASE_DELAY_MS = 750;

/**
 * What the server asks of a front door, whichever credential is behind it.
 * `signIn` takes the parsed JSON body of the login call and answers a session or
 * nothing; a body of the wrong shape for the kind is simply a failed sign-in,
 * with the same delay. Failures are uniform within one kind of door: the error
 * code differs between kinds, but never between a wrong user, a wrong password
 * and a malformed body.
 */
export interface FrontDoor {
  readonly kind: "passphrase" | "account";
  signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined>;
  /** True only for a cookie this door signed and that has not expired. */
  accepts(cookie: string | undefined): boolean;
}

export function wrongAnswerDelay(): Promise<void> {
  return new Promise((wait) => setTimeout(wait, WRONG_PASSPHRASE_DELAY_MS));
}

/**
 * Signs and checks the session cookie, `<expiresAt>.<hmac>`. An optional
 * binding is mixed into what is signed (not into the cookie's shape), which is
 * how a session is tied to something that can change under it. Without one the
 * signature covers the timestamp alone, exactly as it always has, so cookies
 * issued before the account existed keep validating.
 */
class SessionSigner {
  readonly #signing: Buffer;

  constructor(signing: Buffer) {
    this.#signing = signing;
  }

  issue(binding?: string): Session {
    const expiresAt = Date.now() + SESSION_TTL_MS;
    return { cookie: `${expiresAt}.${this.#sign(String(expiresAt), binding)}`, expiresAt };
  }

  accepts(cookie: string | undefined, binding?: string): boolean {
    if (cookie === undefined) return false;
    const [stamp, signature] = cookie.split(".");
    if (stamp === undefined || signature === undefined) return false;

    // Byte lengths, not string lengths: a non-ASCII signature can match in
    // characters and differ in bytes, and `timingSafeEqual` throws on that.
    const given = Buffer.from(signature);
    const expected = Buffer.from(this.#sign(stamp, binding));
    if (given.length !== expected.length) return false;
    if (!timingSafeEqual(given, expected)) return false;

    const expiresAt = Number(stamp);
    return Number.isFinite(expiresAt) && expiresAt > Date.now();
  }

  #sign(stamp: string, binding: string | undefined): string {
    // The separator cannot occur in a timestamp, so a bound signature can never
    // collide with an unbound one over a different stamp.
    return createHmac("sha256", this.#signing)
      .update(binding === undefined ? stamp : `${stamp}.${binding}`)
      .digest("hex");
  }
}

export class PanelAuth implements FrontDoor {
  readonly kind = "passphrase";
  readonly #hash: Buffer;
  readonly #salt: Buffer;
  readonly #signer: SessionSigner;

  /**
   * @param keyPath Where to keep the session signing key. Without it the key is
   *   fresh per process, so every restart signs people out — correct as
   *   revocation, but during development it turns each rebuild into a login and
   *   pushes people towards turning the front door off entirely.
   */
  constructor(passphrase: string, keyPath?: string) {
    // Trimmed on both sides of the comparison. A pasted passphrase carries a
    // trailing space often enough that rejecting it is a bug, not strictness:
    // the character is invisible, so the failure looks like a wrong password.
    const secret = passphrase.trim();
    if (secret.length < 12) {
      throw new Error("PONTIX_PANEL_PASSPHRASE must be at least 12 characters.");
    }
    this.#salt = randomBytes(16);
    this.#hash = scryptSync(secret, this.#salt, 64);
    this.#signer = new SessionSigner(keyPath === undefined ? randomBytes(32) : loadSigningKey(keyPath));
  }

  async signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined> {
    const passphrase = typeof body?.["passphrase"] === "string" ? body["passphrase"] : "";
    return (await this.verify(passphrase)) ? this.issue() : undefined;
  }

  /** Constant-time, and slow on the wrong answer. */
  async verify(passphrase: string): Promise<boolean> {
    const candidate = scryptSync(passphrase.trim(), this.#salt, 64);
    const ok = candidate.length === this.#hash.length && timingSafeEqual(candidate, this.#hash);
    if (!ok) await wrongAnswerDelay();
    return ok;
  }

  issue(): Session {
    return this.#signer.issue();
  }

  /** True only for a cookie this process signed and that has not expired. */
  accepts(cookie: string | undefined): boolean {
    return this.#signer.accepts(cookie);
  }
}

/**
 * The front door backed by the owner's account file instead of an environment
 * passphrase.
 *
 * Sessions are bound to the stored record's fingerprint, and the file is
 * re-checked on every call, so a password change (here or by the reset CLI in
 * another process) signs everyone out at once with no restart. If the file turns
 * unreadable or disappears the door fails closed: no sign-in, no session. Never
 * open: a missing account is for setup to handle, not for this class to wave
 * people through.
 */
export class AccountAuth implements FrontDoor {
  readonly kind = "account";
  readonly #store: OwnerAccountStore;
  readonly #signer: SessionSigner;
  readonly #logger: Pick<Logger, "warn"> | undefined;
  /**
   * The last state reported, so a change is logged once and not on every
   * request. Undefined until the first look: a file that is valid the first
   * time anyone looks says nothing, and one that was never valid here must not
   * later be described as "usable again".
   */
  #reported: string | undefined;
  #everValid = false;

  constructor(store: OwnerAccountStore, keyPath?: string, logger?: Pick<Logger, "warn">) {
    this.#store = store;
    this.#logger = logger;
    this.#signer = new SessionSigner(keyPath === undefined ? randomBytes(32) : loadSigningKey(keyPath));
  }

  async signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined> {
    const username = body?.["username"];
    const password = body?.["password"];
    const record = this.#look();
    if (record.state !== "valid" || typeof username !== "string" || typeof password !== "string") {
      await wrongAnswerDelay();
      return undefined;
    }
    // Rejected before any hashing: a megabyte "password" must not cost scrypt
    // time or memory. The same delay as any other failure.
    if (validatePassword(password) === "password_too_long") {
      await wrongAnswerDelay();
      return undefined;
    }
    const ok = await checkCredentials(record.record, username, password);
    if (!ok) {
      await wrongAnswerDelay();
      return undefined;
    }
    // Bound to the record that was verified, not to whatever is on disk by now:
    // if the password changed while hashing, this session is born stale and the
    // next request refuses it.
    return this.#signer.issue(record.fingerprint);
  }

  /**
   * The HTTP answer stays generic, so the only place the owner can learn that
   * the account file went bad or missing is the log. Reported on change only,
   * with the state and reason and the path, never the file's contents.
   */
  #look(): OwnerRead {
    const record = this.#store.read();
    const state = record.state === "invalid" ? `invalid: ${record.reason}` : record.state === "absent" ? "missing" : "valid";
    if (state !== this.#reported) {
      const was = this.#reported;
      this.#reported = state;
      const wasEverValid = this.#everValid;
      if (state === "valid") this.#everValid = true;
      // Silent only for the very first look finding a good file.
      if (this.#logger !== undefined && !(state === "valid" && was === undefined)) {
        const meta = { path: this.#store.path, state, ...(was === undefined ? {} : { was }) };
        this.#logger.warn(
          state !== "valid"
            ? "pontix-panel: owner account file is not usable, sign-in is refused"
            : wasEverValid
              ? "pontix-panel: owner account file is usable again"
              : "pontix-panel: owner account file is now usable",
          meta,
        );
      }
    }
    return record;
  }

  accepts(cookie: string | undefined): boolean {
    const record = this.#look();
    return record.state === "valid" && this.#signer.accepts(cookie, record.fingerprint);
  }

  /**
   * A session for the account as it is on disk now, without asking for the
   * password again: for the one caller that has just proved more than a
   * password (the setup code) and created the record. Undefined unless the file
   * is valid, so it can never mint a session for a state it did not check.
   */
  startSession(): Session | undefined {
    const record = this.#look();
    return record.state === "valid" ? this.#signer.issue(record.fingerprint) : undefined;
  }
}

/**
 * Every state-changing request must carry the session value in a header too.
 *
 * A cookie alone rides along on a cross-site form post; a header the browser
 * will not add for another origin is what stops that.
 */
export function csrfOk(cookie: string | undefined, header: string | undefined): boolean {
  return cookie !== undefined && header !== undefined && cookie === header;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

/**
 * The session signing key, kept across restarts.
 *
 * Written 0600 beside the panel's own config. Losing it signs everyone out,
 * which is exactly the revocation you want; deleting the file is how you do it
 * deliberately rather than by accident on every rebuild.
 */
export function loadSigningKey(path: string): Buffer {
  try {
    const existing = readFileSync(path);
    if (existing.length >= 32) return existing;
  } catch {
    // No key yet, or one we cannot read. Either way, mint a fresh one below.
  }
  const key = randomBytes(32);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, key, { mode: 0o600 });
  chmodSync(path, 0o600);
  return key;
}
