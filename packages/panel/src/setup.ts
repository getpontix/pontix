import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Logger } from "@pontix/core";
import { AccountAuth, wrongAnswerDelay, type FrontDoor, type Session } from "./auth.js";
import { OwnerAccountStore, type OwnerRead, type ValidationError } from "./owner-account.js";

/**
 * First-run setup: how a panel with no passphrase and no account gets its owner.
 *
 * Whoever opens an unclaimed panel first would own it, so the claim needs proof
 * of access to the machine: a code printed in the server's own log at start. It
 * lives in memory only, is new at every start, and dies the moment an account
 * exists. Nothing here ever returns, logs or stores it anywhere else.
 */

/** Crockford base32 without I, L, O and U: nothing that reads as a digit or an obscenity. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 20; // 20 symbols x 5 bits = 100 bits
const GROUP = 4;

/**
 * 100 bits from the CSPRNG, shown as `XXXX-XXXX-XXXX-XXXX-XXXX`. Each symbol
 * takes 5 bits of a random byte; 256 is a multiple of 32, so there is no modulo
 * bias. Far past what guessing can reach at the delay a wrong code costs, which
 * is why there is no lockout (a lockout would let anyone deny the owner setup).
 */
export function generateSetupCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let symbols = "";
  for (const byte of bytes) symbols += ALPHABET[byte & 31];
  return symbols.match(new RegExp(`.{${GROUP}}`, "g"))!.join("-");
}

/**
 * What is compared: case, spaces and dashes do not matter, and the letters
 * Crockford treats as look-alikes (O for 0, I and L for 1) are read as the digit,
 * so a code retyped from a terminal still works.
 */
function canonicalCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export type DoorKind = "setup" | "account" | "passphrase" | "open";

export type ClaimResult =
  | { readonly kind: "ok"; readonly session: Session }
  | { readonly kind: "wrong_code" }
  | { readonly kind: "invalid"; readonly error: ValidationError }
  /** The window is closed: an account exists, existed, or the file is not trustworthy. */
  | { readonly kind: "closed" };

/**
 * The front door of a panel that signs in with the owner's account, including
 * the time before there is one.
 *
 * Setup is open only while the file is absent AND this process has never seen
 * anything else at that path. Any other state, even one that later goes away,
 * closes it for good in this process: otherwise deleting the file at runtime, or
 * a momentary read fault, would hand the claim to whoever holds the code.
 */
export class OwnerDoor implements FrontDoor {
  readonly kind = "account";
  readonly #store: OwnerAccountStore;
  readonly #inner: AccountAuth;
  readonly #logger: Pick<Logger, "warn"> | undefined;
  #claimable: boolean;
  #code: Buffer | undefined;
  #plainCode: string | undefined;

  constructor(store: OwnerAccountStore, keyPath?: string, logger?: Pick<Logger, "warn">) {
    this.#store = store;
    this.#logger = logger;
    this.#inner = new AccountAuth(store, keyPath, logger);
    const first = store.read();
    this.#claimable = first.state === "absent";
    if (this.#claimable) {
      this.#plainCode = generateSetupCode();
      this.#code = digest(canonicalCode(this.#plainCode));
    } else {
      // Looked at once now so an unusable file is logged at start, with its
      // path and reason, by the same code that logs every later change.
      this.#inner.accepts(undefined);
    }
  }

  /** Whether the panel is waiting for its owner. Looks at the file, so a file made elsewhere ends it. */
  settingUp(): boolean {
    if (!this.#claimable) return false;
    const read = this.#store.read();
    if (read.state === "absent") return true;
    this.#close(read);
    return false;
  }

  /** The code to print, only while setup is open. */
  currentCode(): string | undefined {
    return this.settingUp() ? this.#plainCode : undefined;
  }

  async signIn(body: Record<string, unknown> | undefined): Promise<Session | undefined> {
    if (this.settingUp()) {
      // Same delay and same answer as any wrong login; the file is not touched.
      await wrongAnswerDelay();
      return undefined;
    }
    return this.#inner.signIn(body);
  }

  accepts(cookie: string | undefined): boolean {
    return !this.settingUp() && this.#inner.accepts(cookie);
  }

  /**
   * The setup call. The code is checked before anything else is read from the
   * body or hashed, so someone without it learns nothing and spends no scrypt
   * work. A wrong code costs the same delay as a wrong password.
   */
  async claim(body: Record<string, unknown> | undefined): Promise<ClaimResult> {
    if (!this.settingUp()) return { kind: "closed" };
    const given = typeof body?.["code"] === "string" ? canonicalCode(body["code"]) : "";
    const expected = this.#code;
    // Digests, so the comparison does not depend on the lengths involved.
    if (expected === undefined || !timingSafeEqual(digest(given), expected)) {
      await wrongAnswerDelay();
      return { kind: "wrong_code" };
    }
    // Only a courtesy, to skip hashing for a window that closed during the
    // delay. It is not what makes a claim single-winner: that is
    // `store.create`, whose exclusive link lets exactly one of any number of
    // concurrent claims through.
    if (!this.settingUp()) return { kind: "closed" };

    const username = typeof body?.["username"] === "string" ? body["username"] : "";
    const password = typeof body?.["password"] === "string" ? body["password"] : "";
    const created = await this.#store.create(username, password);
    if (!created.ok) {
      if (created.error === "already_exists") {
        // Lost the race: someone else's account is the file now.
        this.#close(this.#store.read());
        return { kind: "closed" };
      }
      // The code stays good: a typo in the password must not cost the owner a restart.
      return { kind: "invalid", error: created.error };
    }
    this.#close(undefined);
    const session = this.#inner.startSession();
    if (session === undefined) throw new Error("The owner account was created but cannot be read back.");
    return { kind: "ok", session };
  }

  /**
   * Ends setup for this process. `observed` is what closed it, or undefined for
   * a successful claim, which needs no explanation. Any other reason is logged
   * once, because from outside it looks like setup just stopped working.
   */
  #close(observed: OwnerRead | undefined): void {
    if (this.#claimable && observed !== undefined) {
      const state = observed.state === "invalid" ? `invalid: ${observed.reason}` : observed.state;
      this.#logger?.warn(
        "pontix-panel: first-run setup is closed, because the owner account file is no longer absent. " +
          "If there is still no usable account, restart the panel to open setup again with a new code.",
        { path: this.#store.path, state },
      );
    }
    this.#claimable = false;
    this.#code = undefined;
    this.#plainCode = undefined;
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * The start-up block that shows the setup code, or nothing when there is no code
 * (setup is not open). The only place the code is ever written out.
 *
 * Pure so the wording can be tested. The address is what the person should open:
 * the public URL when the operator set one, otherwise the bound address, where a
 * wildcard bind (0.0.0.0, ::) becomes `localhost` because a browser cannot open
 * a wildcard, with a line saying what to use from another device.
 */
export function setupBlock(
  code: string | undefined,
  publicUrl: string | undefined,
  address: { readonly host: string; readonly port: number },
): string {
  if (code === undefined) return "";
  const wildcard = address.host === "0.0.0.0" || address.host === "::";
  const host = wildcard ? "localhost" : address.host.includes(":") ? `[${address.host}]` : address.host;
  const where = publicUrl ?? `http://${host}:${address.port}`;
  const rule = "=".repeat(64);
  return [
    "",
    rule,
    "  FIRST-RUN SETUP",
    `  Open ${where} and create your account.`,
    ...(publicUrl === undefined && wildcard
      ? ["  From another device, use this machine's address instead of localhost."]
      : []),
    `  Setup code:  ${code}`,
    "  Needed once, only to prove you can read this log.",
    rule,
    "",
  ].join("\n");
}
