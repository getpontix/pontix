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

/**
 * The path this flow posts to, exported because the manifest has to name the
 * same endpoint and `session.ts` owns only the origin. Origin and path each have
 * one owner; spelling either a second time is how the two drift apart.
 */
export const TOKEN_PATH = "/token";

export interface GcalToken {
  readonly access: string;
}

/** Google's token endpoint answered 400: the refresh token is no good. */
export class RefreshTokenRefused extends PontixError {
  constructor(options: { adapterId?: string; cause?: unknown } = {}) {
    super(
      "auth_required",
      "Google refused the refresh token (the token endpoint answered 400, which is how it reports " +
        "invalid_grant). The usual cause is a Google Cloud project whose publishing status is " +
        '"Testing": its refresh tokens expire after 7 days. Others are a token revoked in the ' +
        "Google account's security settings, or one that was never valid for this client id. " +
        "Sign in again (Sign in with Google Calendar in the panel, or `pontix login gcal`) to store a " +
        "new refresh token, or replace PONTIX_GCAL_REFRESH_TOKEN; a running server picks the change up on its " +
        'own. To stop it recurring, move the project\'s publishing status out of "Testing".',
      options,
    );
    this.name = "RefreshTokenRefused";
  }
}

/**
 * A 400 from this endpoint is almost always `invalid_grant`. The request is
 * built entirely by this file, so `invalid_request` and
 * `unsupported_grant_type` would mean a bug here rather than anything an
 * operator did. The 401 for a wrong client id or secret (`invalid_client`) is
 * a different chore and is deliberately left to core.
 *
 * The status is the only thing to go on: `HttpClient` does not keep the
 * response body, which is where Google says `invalid_grant`.
 */
function isBadRequest(error: unknown): boolean {
  return error instanceof PontixError && error.upstreamStatus === 400;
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
 * out of band, because pontix cannot ship an OAuth client: the repository is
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
        payload = await client.requestJson<unknown>(TOKEN_PATH, {
          method: "POST",
          // A refresh-token grant only mints another access token, so repeating it creates nothing.
          safeToRepeat: true,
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
