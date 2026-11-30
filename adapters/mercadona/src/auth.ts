import {
  PontixError,
  applyMapper,
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";

/** The credential field the refresh token lives in, which `persistCredential` names too. */
const REFRESH_TOKEN_FIELD = "refreshToken";

export interface MercadonaToken {
  readonly access: string;
  /** Every data endpoint is scoped by it, so it travels with the token. */
  readonly customerId: string;
}

/**
 * Mercadona did not accept the saved refresh token.
 *
 * `auth_required`, never `upstream_unavailable`: the service answered, and what
 * it said is that this session is over. Only a person can fix it, by signing in
 * again in a browser.
 */
export class SessionRefused extends PontixError {
  constructor(options: { adapterId?: string; cause?: unknown } = {}) {
    super(
      "auth_required",
      "Mercadona did not accept the saved session; sign in again. Use Sign in with Mercadona (Sign in again with Mercadona " +
        "once connected) in the panel (or `pontix login mercadona`) to store a new one.",
      options,
    );
    this.name = "SessionRefused";
  }
}

/**
 * Mercadona answers a refresh token it no longer accepts with a 400 or a 401,
 * and answers a wrong password with a 400 too (`No valid credentials found`),
 * so both mean the same thing here. The request is built entirely by this file,
 * so a 4xx would not be this adapter's own mistake, and a person is who must act.
 * The status is the only thing to go on: `HttpClient` does not keep the body.
 */
function isRefused(error: unknown): boolean {
  return error instanceof PontixError && (error.upstreamStatus === 400 || error.upstreamStatus === 401);
}

/**
 * A field the definition marks `required`, checked again here.
 *
 * Not redundant with `required: true`. That lives in `mappers.json`, which is
 * **data** — editable without a release, which is the whole point of it — and
 * the failure mode of trusting it is `String(null)`: a bearer token with the
 * literal value "null", sent to a real service on somebody's behalf. A mutation
 * proved that path was open: with `required` deleted from the definition, every
 * test still passed.
 */
function mustHave(value: unknown, describe: string, payload: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  throw upstreamChanged(ADAPTER_ID, describe, payload);
}

/**
 * Mercadona's session is a refresh token, obtained once in a browser.
 *
 * The password login cannot be driven from a server: the storefront sends
 * `{ username, password, recaptcha_token }`, and the token is minted by
 * reCAPTCHA Enterprise in the person's browser. Pontix never mints it. The
 * refresh call — `POST /auth/tokens/ { refresh_token }` — needs none, so the
 * person signs in once (`browserLogin` in the manifest) and this flow keeps the
 * session alive from the token that sign-in captured.
 *
 * There is no `renew`, deliberately: the response carries no expiry, and the
 * refresh exchange *is* the renewal. Core recovers a rejected access token by
 * running `login` again, which is this same call.
 *
 * **Rotation.** A response can carry a new `refresh_token`, and a service that
 * revokes on use kills the old one the moment it is exchanged. So a changed one
 * is saved through `context.persistCredential` and held here for the rest of
 * the session, because `context.credentials` is frozen at what was resolved. A
 * response without one, or with the same, changes nothing. Exchanges are
 * single-flight: a token spent twice in parallel would have the second refused.
 * One flow per session, never shared, because the rotated token lives in this
 * closure.
 *
 * **Where the field names live.** In `mappers.json`, like every other field name.
 *
 * `loginClient` must be an *unauthenticated* client. Handing it the session
 * that depends on this flow would make authentication recurse into itself.
 */
export function createAuthFlow(loginClient: HttpClient): AuthFlow<MercadonaToken> {
  let rotated: string | undefined;
  let inFlight: Promise<{ token: MercadonaToken }> | undefined;

  async function exchange(context: AdapterContext): Promise<{ token: MercadonaToken }> {
    const used = rotated ?? context.credentials[REFRESH_TOKEN_FIELD] ?? "";

    let payload: unknown;
    try {
      payload = await loginClient.requestJson<unknown>("/auth/tokens/", {
        method: "POST",
        // A refresh only mints another access token, so repeating it creates nothing in the account.
        safeToRepeat: true,
        body: { refresh_token: used },
      });
    } catch (error) {
      if (isRefused(error)) throw new SessionRefused({ adapterId: ADAPTER_ID, cause: error });
      throw error;
    }

    // Both `access` and `customerId` are `required` in the definition, so a 200
    // without them throws `upstream_changed` from the engine — reporting the
    // keys it did receive and never a value.
    const mapped = applyMapper(MAPPERS, "token", payload, ADAPTER_ID);
    const next = mapped["refresh"];
    if (typeof next === "string" && next !== "" && next !== used) {
      rotated = next;
      // Not caught: the runtime already logs a failed store write and does not
      // throw it, so what can still throw here is a contract error, which is a
      // bug in this adapter and must surface.
      await context.persistCredential(REFRESH_TOKEN_FIELD, next);
    }

    return {
      token: {
        access: mustHave(mapped["access"], "The token response (access token)", payload),
        customerId: mustHave(mapped["customerId"], "The token response (customer id)", payload),
      },
    };
  }

  return {
    login(context: AdapterContext) {
      inFlight ??= exchange(context).finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },

    authorize: (token: MercadonaToken) => bearer(token.access),
  };
}
