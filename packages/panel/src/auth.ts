import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { OwnerAccountStore, checkCredentials, validatePassword } from "./owner-account.js";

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
 * with the same delay, so the response never says which kind of door this is.
 */
export interface FrontDoor {
  readonly kind: "passphrase" | "account";
  signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined>;
  /** True only for a cookie this door signed and that has not expired. */
  accepts(cookie: string | undefined): boolean;
}

function wrongAnswerDelay(): Promise<void> {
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

    const expected = this.#sign(stamp, binding);
    if (signature.length !== expected.length) return false;
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;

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

  constructor(store: OwnerAccountStore, keyPath?: string) {
    this.#store = store;
    this.#signer = new SessionSigner(keyPath === undefined ? randomBytes(32) : loadSigningKey(keyPath));
  }

  async signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined> {
    const username = body?.["username"];
    const password = body?.["password"];
    const record = this.#store.read();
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

  accepts(cookie: string | undefined): boolean {
    const record = this.#store.read();
    return record.state === "valid" && this.#signer.accepts(cookie, record.fingerprint);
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
