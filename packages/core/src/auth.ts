import { PontixError } from "./errors.js";
import type { AdapterContext } from "./adapter.js";

/**
 * How an adapter stays authenticated.
 *
 * The *lifecycle* is the same everywhere — obtain a token, notice when it dies,
 * recover once, then stop and tell the operator — so it lives here. The *flow*
 * is different for every service, so it stays in the adapter: one supermarket
 * posts an email and a password, another needs a handshake call first and an
 * MD5 of the password, a telco needs a browser round-trip. None of that belongs
 * in shared code.
 */
export interface AuthFlow<TToken> {
  /** Full authentication from `context.credentials`. The only mandatory path. */
  login(context: AdapterContext): Promise<AuthResult<TToken>>;

  /**
   * Cheaper renewal when the service offers one (a refresh token, a session
   * extension). Omit it and a dead token is recovered with a full `login`.
   *
   * Receives the dead token on purpose: a refresh token usually travels
   * alongside the access token that just expired.
   */
  renew?(current: TToken, context: AdapterContext): Promise<AuthResult<TToken>>;

  /**
   * How the token reaches the wire. Most services want
   * `{ authorization: "Bearer ..." }`; some want several custom headers.
   */
  authorize(token: TToken): Readonly<Record<string, string>>;
}

export interface AuthResult<TToken> {
  readonly token: TToken;
  /**
   * Epoch millis at which the token stops working, when the service says so.
   * Present enables renewal *before* a request fails; absent means the only
   * way to learn the token died is a rejected request.
   */
  readonly expiresAt?: number;
}

export interface AuthSessionOptions {
  /** How long before a known expiry to renew anyway. Covers clock skew and flight time. */
  readonly renewSkewMs?: number;
  /** Named in operator messages, so two accounts of one adapter can be told apart. */
  readonly account?: string;
}

interface Entry<TToken> {
  readonly token: TToken;
  readonly expiresAt: number | undefined;
  /** Set once a request came back rejected, so the token is not offered again. */
  dead: boolean;
}

/** True for the two error codes that mean "the credentials themselves are the problem". */
function isAuthRejection(error: unknown): boolean {
  return (
    error instanceof PontixError && (error.code === "auth_failed" || error.code === "auth_required")
  );
}

/**
 * Holds one adapter's authenticated state and owns the recovery decision.
 *
 * Two properties matter more than they look:
 *
 * - **Single flight.** A model fires tool calls in parallel. Ten calls holding
 *   an expired token must cause one re-authentication, not ten.
 * - **A terminal state.** When a fresh login is itself rejected, the operator
 *   has to act — wrong password, locked account, a new challenge. Retrying on
 *   every subsequent call would hammer a login endpoint we do not own and hide
 *   the real problem, so the session latches and says so.
 */
export class AuthSession<TToken> {
  readonly #flow: AuthFlow<TToken>;
  readonly #context: AdapterContext;
  readonly #adapterId: string;
  readonly #renewSkewMs: number;
  readonly #account: string | undefined;

  #entry: Entry<TToken> | undefined;
  #inFlight: Promise<TToken> | undefined;
  #operatorAction: string | undefined;

  constructor(
    flow: AuthFlow<TToken>,
    context: AdapterContext,
    adapterId: string,
    options: AuthSessionOptions = {},
  ) {
    this.#flow = flow;
    this.#context = context;
    this.#adapterId = adapterId;
    this.#renewSkewMs = options.renewSkewMs ?? 30_000;
    this.#account = options.account;
  }

  /** Auth headers for the next request, authenticating or renewing if needed. */
  async headers(): Promise<Record<string, string>> {
    return { ...this.#flow.authorize(await this.#ensure()) };
  }

  /** The live token, for adapters that need more than headers (a customer id, say). */
  async token(): Promise<TToken> {
    return await this.#ensure();
  }

  /**
   * Marks the current token dead after an upstream rejected it. The token
   * object is kept, because renewal usually needs the refresh half of it.
   */
  invalidate(): void {
    if (this.#entry !== undefined) this.#entry.dead = true;
  }

  /** True once only the operator can fix this. */
  get needsOperator(): boolean {
    return this.#operatorAction !== undefined;
  }

  async #ensure(): Promise<TToken> {
    if (this.#operatorAction !== undefined) {
      throw new PontixError("auth_required", this.#operatorAction, { adapterId: this.#adapterId });
    }

    const usable = this.#usable();
    if (usable !== undefined) return usable;

    // Single flight: everyone waiting on a dead token joins the same recovery.
    this.#inFlight ??= this.#acquire().finally(() => {
      this.#inFlight = undefined;
    });
    return await this.#inFlight;
  }

  #usable(): TToken | undefined {
    const entry = this.#entry;
    if (entry === undefined || entry.dead) return undefined;
    if (entry.expiresAt !== undefined && Date.now() + this.#renewSkewMs >= entry.expiresAt) {
      return undefined;
    }
    return entry.token;
  }

  async #acquire(): Promise<TToken> {
    const previous = this.#entry;

    if (previous !== undefined && this.#flow.renew !== undefined) {
      try {
        return this.#store(await this.#flow.renew(previous.token, this.#context));
      } catch (error) {
        if (!isAuthRejection(error)) throw error;
        // A rotated or expired refresh token is ordinary, not a failure worth
        // surfacing. Fall through to a full login.
        this.#context.logger.warn("renewal rejected; falling back to a full login", {
          adapterId: this.#adapterId,
        });
      }
    }

    try {
      return this.#store(await this.#flow.login(this.#context));
    } catch (error) {
      if (!isAuthRejection(error)) throw error;
      // Only an actual rejection latches. A 500 or a dropped connection during
      // login is transient, and the next call deserves a fresh attempt.
      //
      // A flow that already raised `auth_required` knows why, and that is worth
      // more than the generic sentence: "check your credentials" is wrong when
      // they are fine and the token is merely old. `auth_failed` is what an
      // `HttpClient` raises for a bare 401, which knows nothing, so it still
      // gets the generic wording.
      this.#operatorAction =
        error instanceof PontixError && error.code === "auth_required"
          ? error.message
          : `The service rejected the credentials for "${this.#adapterId}"${
              this.#account === undefined ? "" : ` (account "${this.#account}")`
            }. Correct them in the ` +
            `control panel or the environment file; a running server picks up the change on its own.`;
      throw new PontixError("auth_required", this.#operatorAction, {
        adapterId: this.#adapterId,
        cause: error,
      });
    }
  }

  #store(result: AuthResult<TToken>): TToken {
    this.#entry = { token: result.token, expiresAt: result.expiresAt, dead: false };
    return result.token;
  }
}

/** The common case: a bearer token in the `authorization` header. */
export function bearer(token: string): Readonly<Record<string, string>> {
  return { authorization: `Bearer ${token}` };
}
