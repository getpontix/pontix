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
 * Where this flow posts, exported because the manifest has to name the same
 * endpoint and `session.ts` owns only the origin. Origin and path each have one
 * owner; spelling either a second time is how the two drift apart.
 */
export const TOKEN_PATH = "/realms/wallapop-internal/protocol/openid-connect/token";

/**
 * Wallapop's mobile app is a public client with a fixed id, not one the
 * operator registers, so it is a constant here and in the manifest's `oauth`
 * rather than a credential field.
 */
export const CLIENT_ID = "ios";

/** The credential field the refresh token lives in, which `persistCredential` names too. */
const REFRESH_TOKEN_FIELD = "refreshToken";

export interface WallapopToken {
  readonly access: string;
}

/** Wallapop's token endpoint answered 400: the refresh token is no good. */
export class RefreshTokenRefused extends PontixError {
  constructor(options: { adapterId?: string; cause?: unknown } = {}) {
    super(
      "auth_required",
      "Wallapop refused the refresh token (the token endpoint answered 400, which is how it reports " +
        "invalid_grant). The usual cause is a token that was revoked, for example by signing out of the " +
        "app, or one that was never valid. Run `pontix login wallapop` to sign in again and store a new " +
        "refresh token (Sign in with Wallapop in the panel does the same), or replace " +
        "PONTIX_WALLAPOP_REFRESH_TOKEN; a running server picks the change up on its own.",
      options,
    );
    this.name = "RefreshTokenRefused";
  }
}

/**
 * A 400 from this endpoint is `invalid_grant`. The request is built entirely by
 * this file, so any other 400 would mean a bug here rather than anything an
 * operator did. The status is the only thing to go on: `HttpClient` does not
 * keep the response body.
 */
function isBadRequest(error: unknown): boolean {
  return error instanceof PontixError && error.upstreamStatus === 400;
}

/**
 * The expiry as core wants it, or nothing — which is the reactive fallback.
 *
 * `expires_in` is seconds from now; core wants epoch milliseconds. Anything
 * unusable returns undefined on purpose: without an expiry core recovers from a
 * rejected request, which is worse but correct.
 */
function lifetime(expiresInSeconds: unknown): { expiresAt?: number } {
  if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) return {};
  if (expiresInSeconds <= 0) return {};
  return { expiresAt: Date.now() + expiresInSeconds * 1_000 };
}

/**
 * Checked again here although the definition marks it `required`: that lives in
 * `mappers.json`, which is editable data, and trusting it risks a bearer token
 * with the literal value "null" sent to a real service on somebody's behalf.
 */
function mustHave(value: unknown, payload: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  throw upstreamChanged(ADAPTER_ID, "The token response (access token)", payload);
}

/**
 * Exchanges the operator's refresh token for a ~5 minute access token.
 *
 * There is no `renew`, deliberately: the refresh exchange *is* the renewal, and
 * core falls back to `login` on its own.
 *
 * The realm may rotate the refresh token: a response can carry a new
 * `refresh_token`, and a realm that revokes on use kills the old one the moment
 * it is exchanged. So a rotated token is saved through
 * `context.persistCredential` (the next start must not begin with a dead one)
 * and held here for the rest of the session, because `context.credentials` is
 * frozen at what was resolved. A response with no `refresh_token`, or the same
 * one, changes nothing. If the save fails the token is still used in this
 * session; the runtime logs the failure (this file does not) and only the next
 * start is at risk.
 *
 * Exchanges are single-flight per session: a single-use token spent twice in
 * parallel would have the second exchange refused, so concurrent callers share
 * one exchange and one result.
 *
 * There is no browser step at runtime. `pontix login wallapop` obtains the
 * refresh token once, in a browser, and stores it as a credential.
 *
 * One flow per session, never shared: the rotated token and the in-flight
 * exchange live in this closure, so a flow reused across sessions or accounts
 * would send one account's token for another. `session.ts` builds one per
 * `createSession`, and a new session starts from its own resolved credentials.
 *
 * `client` must be unauthenticated and point at `https://accounts.wallapop.com`:
 * this call obtains a token rather than presents one.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<WallapopToken> {
  // The newest refresh token this session knows, once the realm has rotated it.
  let rotated: string | undefined;
  let inFlight: Promise<{ token: WallapopToken; expiresAt?: number }> | undefined;

  async function exchange(context: AdapterContext): Promise<{ token: WallapopToken; expiresAt?: number }> {
    const used = rotated ?? context.credentials[REFRESH_TOKEN_FIELD] ?? "";
    // A string, because `HttpClient` sends a string untouched and would
    // JSON-encode anything else; `URLSearchParams` also encodes `&` and `=`.
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: used,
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
    const next = mapped["refreshToken"];
    if (typeof next === "string" && next !== "" && next !== used) {
      rotated = next;
      // Not caught: the runtime already logs a failed store write and does not
      // throw it, so what can still throw here is a contract error
      // (`invalid_input` for an undeclared or empty field), which is a bug in
      // this adapter and must surface.
      await context.persistCredential(REFRESH_TOKEN_FIELD, next);
    }
    return {
      token: { access: mustHave(mapped["accessToken"], payload) },
      ...lifetime(mapped["expiresInSeconds"]),
    };
  }

  return {
    login(context: AdapterContext) {
      inFlight ??= exchange(context).finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },

    authorize: (token: WallapopToken) => bearer(token.access),
  };
}
