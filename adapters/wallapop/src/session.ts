import { AuthSession, HttpClient, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { createAuthFlow, type WallapopToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

/**
 * Scheme and host, no path: the manifest appends `TOKEN_PATH` to it. Exported
 * so `oauth.tokenUrl` is built from this rather than typed a second time.
 */
export const TOKEN_ORIGIN = "https://accounts.wallapop.com";
const API_URL = "https://api.wallapop.com";

/** What every tool in this connector is handed. See the built connectors. */
export interface WallapopSession extends AdapterSession {
  /** Signed in as the user. For the account's own endpoints only. */
  readonly http: HttpClient;
  /**
   * No token, no session: for the public marketplace endpoints (search, item
   * detail), which the capture showed answering 200 with no bearer at all.
   * See `createSession` for why these do not share `http`.
   */
  readonly publicHttp: HttpClient;
  readonly auth: AuthSession<WallapopToken>;
}

export async function createSession(context: AdapterContext): Promise<WallapopSession> {
  const shared = {
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: { accept: "application/json" },
  } as const;

  // Two clients, one limiter, two hosts: tokens come from `accounts.wallapop.com`
  // and everything else from `api.wallapop.com`. The token client carries no
  // session — obtaining a token cannot require one.
  const auth = new AuthSession(
    createAuthFlow(new HttpClient({ ...shared, baseUrl: TOKEN_ORIGIN })),
    context,
    ADAPTER_ID,
  );
  const http = new HttpClient({ ...shared, baseUrl: API_URL, auth });

  // Public reads get a client with no `auth`, on purpose. Anyone browsing
  // es.wallapop.com can search and open an ad without signing in, and the
  // capture confirmed both answer without a bearer. Routing them through `http`
  // would make every search exchange the refresh token for an access token, and
  // Keycloak may rotate a refresh token when it is used: spending it on reads
  // that never needed it risks locking the user out of `pontix login` for
  // nothing. It also means search keeps working when the stored credential has
  // expired. The headers are the ones the web app sends and the capture used.
  const publicHttp = new HttpClient({
    ...shared,
    baseUrl: API_URL,
    defaultHeaders: {
      ...shared.defaultHeaders,
      "x-deviceos": "0",
      origin: "https://es.wallapop.com",
      referer: "https://es.wallapop.com/",
    },
  });

  return {
    http,
    publicHttp,
    auth,
    async healthcheck(): Promise<void> {
      // Ask for the token first, so a refused credential is reported as one and
      // not as an endpoint that happens to be failing. Then the cheapest
      // authenticated read there is. Deliberately unparsed: a shape change
      // should surface from a tool the user called, not stop the server starting.
      await auth.token();
      await http.request("/api/v3/users/me");
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
