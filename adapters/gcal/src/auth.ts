import {
  AuthSession,
  ConduitError,
  applyMapper,
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@conduit/core";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";

export interface GcalToken {
  readonly access: string;
}

/**
 * Google's token endpoint answered 400: the refresh token is no good.
 *
 * Its own class rather than a `ConduitError` thrown in place, because core
 * cannot carry this message to the operator on its own — see `GcalAuthSession`.
 */
export class RefreshTokenRefused extends ConduitError {
  constructor(options: { adapterId?: string; cause?: unknown } = {}) {
    super(
      "auth_required",
      "Google refused the refresh token (the token endpoint answered 400, which is how it reports " +
        "invalid_grant). The usual cause is a Google Cloud project whose publishing status is " +
        '"Testing": its refresh tokens expire after 7 days. Others are a token revoked in the ' +
        "Google account's security settings, or one that was never valid for this client id. " +
        "Obtain a new refresh token for this client and replace CONDUIT_GCAL_REFRESH_TOKEN (or the " +
        "refreshToken field in the control panel); a running server picks the change up on its " +
        'own. To stop it recurring, move the project\'s publishing status out of "Testing".',
      options,
    );
    this.name = "RefreshTokenRefused";
  }
}

/**
 * `HttpClient` reports a non-retryable status as `upstream_unavailable` and
 * keeps nothing but the number, in the message — the response body, which is
 * where Google says `invalid_grant`, is gone by the time it reaches here.
 *
 * So this reads the status off the message. It is a coupling to core's wording,
 * and `auth.test.ts` pins it against the real `HttpClient` rather than a copy
 * of the sentence, so a reworded message fails there instead of quietly turning
 * the operator's most common failure into "the service did not answer".
 *
 * A 400 from this endpoint is almost always `invalid_grant`. The request is
 * built entirely by this file, so `invalid_request` and
 * `unsupported_grant_type` would mean a bug here rather than anything an
 * operator did. The 401 for a wrong client id or secret (`invalid_client`) is
 * a different chore and is deliberately left to core.
 */
function isBadRequest(error: unknown): boolean {
  return (
    error instanceof ConduitError &&
    error.code === "upstream_unavailable" &&
    / responded 400 for /.test(error.message)
  );
}

/**
 * The expiry as core wants it, or nothing — which is the reactive fallback.
 *
 * `expires_in` is seconds from now; core wants epoch milliseconds. Anything
 * unusable returns undefined on purpose: without an expiry core recovers from a
 * rejected request, which is worse but correct, and a renewal scheduled from a
 * number nobody could interpret would be wrong in a way nothing reports.
 */
function lifetime(expiresInSeconds: unknown): { expiresAt?: number } {
  if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) return {};
  if (expiresInSeconds <= 0) return {};
  return { expiresAt: Date.now() + expiresInSeconds * 1_000 };
}

/**
 * Checked again here although the definition marks it `required`. That lives in
 * `mappers.json`, which is editable data, and the failure mode of trusting it
 * is `String(null)`: a bearer token with the literal value "null" sent to a real
 * service on somebody's behalf.
 */
function mustHave(value: unknown, payload: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  throw upstreamChanged(ADAPTER_ID, "The token response (access token)", payload);
}

/**
 * Exchanges the operator's refresh token for a short-lived access token.
 *
 * There is no `renew`, deliberately. The refresh token *is* the renewal: it is
 * a credential like any other, it never changes, and every new access token
 * comes from this same exchange. A `renew` would be the same request under a
 * second name, and core would fall back to `login` on its own anyway.
 *
 * There is no browser step at runtime. The operator obtains the refresh token
 * out of band, because conduit cannot ship an OAuth client: the repository is
 * public, so a client secret committed here would not be one.
 *
 * `client` must be unauthenticated and point at `https://oauth2.googleapis.com`:
 * this call obtains a token rather than presents one.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<GcalToken> {
  return {
    async login(context: AdapterContext) {
      // Built here, as a string, because `HttpClient` sends a string untouched
      // and would JSON-encode anything else. `URLSearchParams` also encodes a
      // secret that contains `&` or `=`, which string concatenation would not.
      const body = new URLSearchParams({
        client_id: context.credentials["clientId"] ?? "",
        client_secret: context.credentials["clientSecret"] ?? "",
        refresh_token: context.credentials["refreshToken"] ?? "",
        grant_type: "refresh_token",
      }).toString();

      let payload: unknown;
      try {
        payload = await client.requestJson<unknown>("/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body,
        });
      } catch (error) {
        if (isBadRequest(error)) throw new RefreshTokenRefused({ adapterId: ADAPTER_ID, cause: error });
        throw error;
      }

      const mapped = applyMapper(MAPPERS, "token", payload, ADAPTER_ID);
      return {
        token: { access: mustHave(mapped["accessToken"], payload) },
        ...lifetime(mapped["expiresInSeconds"]),
      };
    },

    authorize: (token: GcalToken) => bearer(token.access),
  };
}

/**
 * An `AuthSession` that does not lose the reason a refresh token was refused.
 *
 * Core latches a rejected login and then words it itself — "the service
 * rejected the credentials" — discarding the message the flow threw and keeping
 * it only as `cause`, which nothing downstream ever displays. For a password
 * that is accurate. Here it sends the operator to check credentials that are
 * fine, when the real answer is "your token is a week old". So the specific
 * message is kept on the way out, for every call after the first as well.
 *
 * The latch itself is still core's: this only changes what is said, never
 * whether Google is asked again. If core ever keeps a flow's own message, this
 * class has nothing left to do and should be deleted.
 */
export class GcalAuthSession extends AuthSession<GcalToken> {
  #refusal: string | undefined;

  override async headers(): Promise<Record<string, string>> {
    try {
      return await super.headers();
    } catch (error) {
      throw this.#explain(error);
    }
  }

  override async token(): Promise<GcalToken> {
    try {
      return await super.token();
    } catch (error) {
      throw this.#explain(error);
    }
  }

  #explain(error: unknown): unknown {
    if (!(error instanceof ConduitError) || error.code !== "auth_required") return error;

    if (error.cause instanceof RefreshTokenRefused) this.#refusal = error.cause.message;
    if (this.#refusal === undefined) return error;

    return new ConduitError("auth_required", this.#refusal, {
      adapterId: ADAPTER_ID,
      cause: error,
    });
  }
}
