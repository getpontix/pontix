import {
  applyMapper,
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@conduit/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";

export interface PlaytomicToken {
  readonly access: string;
  /** Spends once against the renewal endpoint; the service may rotate it. */
  readonly refresh: string;
  /** Every match query is filtered by it, and only the login returns it. */
  readonly userId: string;
}

/** Seconds and milliseconds since the epoch diverge here; 2001 in ms is 1e12. */
const MILLISECOND_EPOCH_FLOOR = 1e12;

/**
 * Reads the published expiry, which is what buys this connector renewal before
 * a request fails rather than after.
 *
 * **Where** the value is read from is in `mappers.json`, with every other field
 * name. What it *means* is here: the wire format was never pinned down, so an
 * ISO timestamp and an epoch in either unit are all accepted. That split is the
 * same one the tools follow — a mapper says where a value comes from, and what
 * we work out from it stays in code.
 *
 * Anything unusable returns undefined on purpose: without an expiry
 * `AuthSession` falls back to recovering from a rejected request, which is
 * worse but correct.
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

/** The expiry as core wants it, or nothing — which is the reactive fallback. */
function lifetime(mapped: Record<string, unknown>): { expiresAt?: number } {
  const expiresAt = readExpiry(mapped["expiresAt"]);
  return expiresAt === undefined ? {} : { expiresAt };
}

/**
 * Playtomic is the proactive lifecycle: the login publishes an expiry and the
 * service offers a renewal endpoint, so a token should never die mid-request.
 *
 * **Where the login's field names live.** In `mappers.json`, with every other
 * field name — not in an interface and five `??` chains here. This file used to
 * declare thirteen speculative keys and pick between them in code, which meant
 * the two responses this connector depends on most were the only ones `conduit
 * capture` could not observe and drift could not report. Both are `object`
 * mappers now, and the engine reports which candidate hit.
 *
 * `client` must be unauthenticated. Both calls here obtain credentials rather
 * than present them, and an authenticated client would need a token to get one.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<PlaytomicToken> {
  return {
    async login(context: AdapterContext) {
      const payload = await client.requestJson<unknown>("/v3/auth/login", {
        method: "POST",
        // A login only mints another token, so repeating it creates nothing in the account.
        safeToRepeat: true,
        body: {
          email: context.credentials["email"],
          password: context.credentials["password"],
          requested_user_roles: ["ROLE_CUSTOMER"],
        },
      });

      // access, refresh and userId are all `required` in the definition, so a
      // 200 without a usable token throws `upstream_changed` from the engine,
      // reporting the keys it did receive and never a value. Wrong credentials
      // arrive as a 401 and become `auth_failed` — a different problem with a
      // different answer.
      const mapped = applyMapper(MAPPERS, "token", payload, ADAPTER_ID);

      return {
        token: {
          access: mustHave(mapped["access"], "The login response (access token)", payload),
          refresh: mustHave(mapped["refresh"], "The login response (refresh token)", payload),
          userId: mustHave(mapped["userId"], "The login response (user id)", payload),
        },
        ...lifetime(mapped),
      };
    },

    async renew(current: PlaytomicToken) {
      const payload = await client.requestJson<unknown>("/v3/auth/token", {
        method: "POST",
        // Stated rather than left to the POST default: the service may rotate the refresh token, so a
        // repeat after a lost response could present one it already retired. Unconfirmed, so no retry.
        safeToRepeat: false,
        body: { refresh_token: current.refresh },
      });

      const mapped = applyMapper(MAPPERS, "renewal", payload, ADAPTER_ID);
      const rotated = mapped["refresh"];

      return {
        token: {
          access: mustHave(mapped["access"], "The renewal response (access token)", payload),
          // The service rotates this only sometimes. Dropping the previous one
          // when the response omits it would make the next renewal impossible.
          refresh: typeof rotated === "string" && rotated !== "" ? rotated : current.refresh,
          // Renewal never repeats it, and every match query needs it.
          userId: current.userId,
        },
        ...lifetime(mapped),
      };
    },

    authorize: (token: PlaytomicToken) => bearer(token.access),
  };
}
