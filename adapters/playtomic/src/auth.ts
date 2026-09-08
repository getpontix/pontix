import {
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@conduit/core";
import { ADAPTER_ID } from "./schema.js";

export interface PlaytomicToken {
  readonly access: string;
  /** Spends once against the renewal endpoint; the service may rotate it. */
  readonly refresh: string;
  /** Every match query is filtered by it, and only the login returns it. */
  readonly userId: string;
}

interface AuthPayload {
  readonly access_token?: unknown;
  readonly accessToken?: unknown;
  readonly token?: unknown;
  readonly refresh_token?: unknown;
  readonly refreshToken?: unknown;
  readonly access_token_expiration?: unknown;
  readonly access_expiration?: unknown;
  readonly accessExpiration?: unknown;
  readonly expires_at?: unknown;
  readonly expiresAt?: unknown;
  readonly user?: { readonly id?: unknown };
  readonly user_id?: unknown;
  readonly userId?: unknown;
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** Seconds and milliseconds since the epoch diverge here; 2001 in ms is 1e12. */
const MILLISECOND_EPOCH_FLOOR = 1e12;

/**
 * Reads the published expiry, which is what buys this connector renewal before
 * a request fails rather than after.
 *
 * The wire format was never pinned down, so an ISO timestamp and an epoch in
 * either unit are all accepted. Anything unusable returns undefined on
 * purpose: without an expiry `AuthSession` falls back to recovering from a
 * rejected request, which is worse but correct.
 *
 * "Unusable" includes a timestamp that is merely *parseable*. An expiry already
 * in the past keeps `#usable()` false forever, so core would renew on every
 * single call — and a tool that resolves the session and then makes a request
 * does that twice per invocation. A service with a skewed clock would turn this
 * connector into a hammer against its own auth endpoint, which is exactly what
 * the shared rate limiter exists to prevent.
 */
export function readExpiry(value: unknown): number | undefined {
  const epoch = toEpochMs(value);
  if (epoch === undefined) return undefined;
  // Not `> Date.now()`: a token expiring within the renewal skew is legitimate,
  // and core is meant to renew it once. Only a past expiry is unusable.
  return epoch > Date.now() ? epoch : undefined;
}

function toEpochMs(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return value < MILLISECOND_EPOCH_FLOOR ? value * 1_000 : value;
  }
  if (typeof value !== "string" || value.trim() === "") return undefined;

  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    return numeric <= 0 ? undefined : numeric < MILLISECOND_EPOCH_FLOOR ? numeric * 1_000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function accessToken(payload: AuthPayload): string | undefined {
  return text(payload.access_token) ?? text(payload.accessToken) ?? text(payload.token);
}

function refreshToken(payload: AuthPayload): string | undefined {
  return text(payload.refresh_token) ?? text(payload.refreshToken);
}

function expiry(payload: AuthPayload): number | undefined {
  return (
    // Verified against a live login: the key is `access_token_expiration` and
    // the value is a zone-less UTC wall clock. Read as local it lands an hour
    // in the past, `readExpiry` refuses a non-future value, and the renewal
    // this connector exists to demonstrate silently never happens.
    readExpiry(payload.access_token_expiration) ??
    readExpiry(payload.access_expiration) ??
    readExpiry(payload.accessExpiration) ??
    readExpiry(payload.expires_at) ??
    readExpiry(payload.expiresAt)
  );
}

/**
 * Playtomic is the proactive lifecycle: the login publishes an expiry and the
 * service offers a renewal endpoint, so a token should never die mid-request.
 *
 * `client` must be unauthenticated. Both calls here obtain credentials rather
 * than present them, and an authenticated client would need a token to get one.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<PlaytomicToken> {
  return {
    async login(context: AdapterContext) {
      const payload = await client.requestJson<AuthPayload>("/v3/auth/login", {
        method: "POST",
        body: {
          email: context.credentials["email"],
          password: context.credentials["password"],
          requested_user_roles: ["ROLE_CUSTOMER"],
        },
      });

      const access = accessToken(payload);
      const refresh = refreshToken(payload);
      const userId = text(payload.user?.id) ?? text(payload.user_id) ?? text(payload.userId);
      if (access === undefined || refresh === undefined || userId === undefined) {
        // A 200 without a usable token is a shape change, not a credential
        // problem: wrong credentials arrive as a 401 and become auth_failed.
        throw upstreamChanged(ADAPTER_ID, "The login response", payload);
      }

      const expiresAt = expiry(payload);
      return { token: { access, refresh, userId }, ...(expiresAt === undefined ? {} : { expiresAt }) };
    },

    async renew(current: PlaytomicToken) {
      const payload = await client.requestJson<AuthPayload>("/v3/auth/token", {
        method: "POST",
        body: { refresh_token: current.refresh },
      });

      const access = accessToken(payload);
      if (access === undefined) throw upstreamChanged(ADAPTER_ID, "The renewal response", payload);

      const expiresAt = expiry(payload);
      return {
        token: {
          access,
          // The service rotates this only sometimes. Dropping the previous one
          // when the response omits it would make the next renewal impossible.
          refresh: refreshToken(payload) ?? current.refresh,
          // Renewal never repeats it, and every match query needs it.
          userId: current.userId,
        },
        ...(expiresAt === undefined ? {} : { expiresAt }),
      };
    },

    authorize: (token: PlaytomicToken) => bearer(token.access),
  };
}
