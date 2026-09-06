import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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

export class PanelAuth {
  readonly #hash: Buffer;
  readonly #salt: Buffer;
  readonly #signing: Buffer;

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
      throw new Error("CONDUIT_PANEL_PASSPHRASE must be at least 12 characters.");
    }
    this.#salt = randomBytes(16);
    this.#hash = scryptSync(secret, this.#salt, 64);
    this.#signing = keyPath === undefined ? randomBytes(32) : loadSigningKey(keyPath);
  }

  /** Constant-time, and slow on the wrong answer. */
  async verify(passphrase: string): Promise<boolean> {
    const candidate = scryptSync(passphrase.trim(), this.#salt, 64);
    const ok = candidate.length === this.#hash.length && timingSafeEqual(candidate, this.#hash);
    if (!ok) await new Promise((wait) => setTimeout(wait, WRONG_PASSPHRASE_DELAY_MS));
    return ok;
  }

  issue(): Session {
    const expiresAt = Date.now() + SESSION_TTL_MS;
    return { cookie: `${expiresAt}.${this.#sign(String(expiresAt))}`, expiresAt };
  }

  /** True only for a cookie this process signed and that has not expired. */
  accepts(cookie: string | undefined): boolean {
    if (cookie === undefined) return false;
    const [stamp, signature] = cookie.split(".");
    if (stamp === undefined || signature === undefined) return false;

    const expected = this.#sign(stamp);
    if (signature.length !== expected.length) return false;
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;

    const expiresAt = Number(stamp);
    return Number.isFinite(expiresAt) && expiresAt > Date.now();
  }

  #sign(value: string): string {
    return createHmac("sha256", this.#signing).update(value).digest("hex");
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
function loadSigningKey(path: string): Buffer {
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
