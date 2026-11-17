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

export interface DuinToken {
  /**
   * NetPulse's `JSESSIONID=<value>` pair. It is what renews `access` without
   * the password, and it is NEVER sent to eGym: see `authorize`.
   */
  readonly cookie: string;
  /** The eGym bearer. Short lived, with no refresh token behind it. */
  readonly access: string;
  /** Names the member in the token route; only the login returns it. */
  readonly exerciserId: string;
  /** `homeClubUuid`. Every eGym read takes it, and only the login returns it. */
  readonly gymLocationId: string;
}

/**
 * A field the definition marks `required`, checked again here.
 *
 * `mappers.json` is data and can be edited without a release, so `required`
 * alone is not trusted: `String(null)` would become a bearer token with the
 * literal value "null", sent to a real service on somebody's behalf.
 */
function mustHave(value: unknown, describe: string, payload: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  throw upstreamChanged(ADAPTER_ID, describe, payload);
}

/**
 * A declared credential, or a refusal to go to the network without it.
 *
 * Unreachable through every path this repository has: the runtime, `pontix
 * check` and `pontix capture` all call `resolveCredentials` first and report a
 * module whose required fields are missing as unavailable, so this adapter is
 * never started without them. It exists because an index read is typed
 * `string | undefined`, and because posting an empty password to somebody's
 * real login is a worse answer than naming what is missing.
 */
function credential(context: AdapterContext, name: string): string {
  const value = context.credentials[name];
  if (value === undefined || value === "") {
    throw new PontixError("auth_required", `No "${name}" credential for ${ADAPTER_ID}.`, {
      adapterId: ADAPTER_ID,
    });
  }
  return value;
}

const SESSION_COOKIE = "JSESSIONID";

/**
 * Only the `name=value` pair goes back, not the `Set-Cookie` line: its
 * attributes (Path, HttpOnly, Secure) are instructions to a browser's cookie
 * jar and are not valid in a `Cookie` request header.
 */
function readSessionCookie(response: Response, payload: unknown): string {
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";", 1)[0]?.trim() ?? "";
    if (pair.startsWith(`${SESSION_COOKIE}=`) && pair.length > SESSION_COOKIE.length + 1) return pair;
  }
  throw upstreamChanged(ADAPTER_ID, `The login response (${SESSION_COOKIE} cookie)`, payload);
}

/** Fetches the eGym bearer with a live NetPulse session. */
async function fetchAccessToken(
  client: HttpClient,
  cookie: string,
  exerciserId: string,
): Promise<string> {
  // `FLS` is the token kind the app asks for on this route, copied from the
  // capture rather than understood: the notes record the path verbatim and
  // nothing explains what the three letters stand for. It is somebody else's
  // constant, so it is quoted, not derived.
  const payload = await client.requestJson<unknown>(
    `/np/micro-web-app/v1.0/exercisers/${encodeURIComponent(exerciserId)}/tokens/FLS`,
    { headers: { cookie } },
  );
  const mapped = applyMapper(MAPPERS, "fitnessToken", payload, ADAPTER_ID);
  return mustHave(mapped["access"], "The eGym token response (access token)", payload);
}

/**
 * Two services, one sign-in: the member logs in to the gym chain's NetPulse,
 * which hands out a short-lived token that eGym accepts.
 *
 * `client` is the NetPulse one and must be unauthenticated. Both calls here
 * obtain credentials rather than present them, so an authenticated client would
 * need a token to get one. The `AuthSession` built from this flow is attached
 * to the eGym client only.
 *
 * **No `expiresAt`.** The service publishes no expiry. "About 20 minutes" is an
 * observation from one capture, not a contract, and hardcoding it would state
 * something about somebody else's API as if it were fact. Absent, core recovers
 * from a rejected request, which is what the capture describes.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<DuinToken> {
  /**
   * Whether the token route last failed on a session this flow had just opened.
   *
   * It separates the two things an unreadable token response can mean. After a
   * fresh login the cookie is as live as it will ever be, so a token route that
   * still cannot be read is the route, not the session — and `renew` must stop
   * offering "sign in again" as the explanation, or every eGym rejection would
   * post the member's password at a service that is going to refuse it anyway.
   */
  let tokenRouteFailedOnAFreshSession = false;

  return {
    async login(context: AdapterContext) {
      // `request`, not `requestJson`: the session is in a response header, which
      // `requestJson` would discard. The form is encoded here because core sends
      // a string body exactly as written.
      const response = await client.request("/np/exerciser/login", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          // The member types an email; NetPulse's form calls the field
          // `username`. The credential is named for what a person supplies.
          username: credential(context, "email"),
          password: credential(context, "password"),
        }).toString(),
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw upstreamChanged(ADAPTER_ID, "The login response (not JSON)", undefined);
      }

      // Wrong credentials arrive as a rejected status and become `auth_failed`;
      // a 200 without these fields is drift, and says which keys it did get.
      const mapped = applyMapper(MAPPERS, "login", payload, ADAPTER_ID);
      const exerciserId = mustHave(mapped["exerciserId"], "The login response (exerciser id)", payload);
      const gymLocationId = mustHave(mapped["gymLocationId"], "The login response (home club)", payload);
      const cookie = readSessionCookie(response, payload);

      let access: string;
      try {
        access = await fetchAccessToken(client, cookie, exerciserId);
      } catch (cause) {
        // This cookie is seconds old, so an unreadable answer here is about the
        // route. Remembered so renewal stops treating the same answer as an
        // expired session and asking for another login.
        if (cause instanceof PontixError && cause.code === "upstream_changed") {
          tokenRouteFailedOnAFreshSession = true;
        }
        throw cause;
      }
      tokenRouteFailedOnAFreshSession = false;

      return { token: { cookie, access, exerciserId, gymLocationId } };
    },

    /**
     * Core tries this before a full login, so without it every expiry would post
     * the member's password again.
     *
     * `AuthSession` in `@pontix/core/adapter` falls back to a full login only when this
     * throws an auth rejection, and rethrows anything else. That matters because
     * nobody has watched NetPulse answer the token route with a dead session: a
     * 401 would recover on its own, but a 200 carrying a sign-in page would
     * arrive here as `upstream_changed`, be rethrown, and leave the connector
     * holding the same dead cookie until the process restarts.
     *
     * So a response this route cannot be read from is treated as the session
     * being over — once. Here, unlike in `login`, there is a cheaper
     * explanation than redesign: we are holding a cookie we believed was live.
     * Being wrong costs one login, which either succeeds, because the session
     * had simply ended, or fails the same way and reports it from there.
     *
     * Only once, because that login is what tells the two apart. If it opened a
     * new session and the token route still could not be read, the route is
     * what changed, and saying "sign in again" to every later rejection would
     * post the member's password at a service already refusing to answer.
     */
    async renew(current: DuinToken) {
      try {
        return {
          token: {
            ...current,
            access: await fetchAccessToken(client, current.cookie, current.exerciserId),
          },
        };
      } catch (cause) {
        const unreadable = cause instanceof PontixError && cause.code === "upstream_changed";
        if (!unreadable || tokenRouteFailedOnAFreshSession) throw cause;
        throw new PontixError(
          "auth_failed",
          `The NetPulse session for ${ADAPTER_ID} no longer buys a token; signing in again.`,
          { adapterId: ADAPTER_ID, cause },
        );
      }
    },

    // The bearer and nothing else. `cookie` is a credential for a different
    // party, the gym chain's NetPulse, and eGym has no business holding it.
    authorize: (token: DuinToken) => bearer(token.access),
  };
}
