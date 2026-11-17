import {
  AuthSession,
  HttpClient,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core/adapter";
import { createAuthFlow, type DuinToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

/**
 * The two hosts the service is spread across. The member signs in on the gym
 * chain's own NetPulse host, and the training data then lives on eGym's, which
 * takes a token the first one issues. They are separate overrides because a
 * test stub has to stand in for each independently.
 */
const NETPULSE_URL = "https://duetsport.netpulse.com";
const EGYM_URL = "https://mwa-api.int.api.egym.com";

/**
 * What NetPulse expects of every request. The capture notes record that the
 * login worked with only these. They are NetPulse's, so eGym does not get them.
 */
const NETPULSE_HEADERS = {
  accept: "application/json",
  "x-np-api-version": "1.5",
  "x-np-app-version": "4.1",
  "user-agent": "MyDuetSports/4.1",
} as const;

/** What every tool in this connector is handed. */
export interface DuinSession extends AdapterSession {
  /**
   * NetPulse: the login and the token eGym accepts, and nothing else yet.
   *
   * It carries no `AuthSession`, so a request made through it goes out with no
   * session cookie. NetPulse does serve the member's profile and membership,
   * but a tool reading those would have to carry the cookie itself — which is
   * why they are not listed here as though this client could already fetch them.
   */
  readonly http: HttpClient;
  /** eGym: catalogue, plans, workouts. Carries the bearer. */
  readonly egymHttp: HttpClient;
  /** For tools that need more than headers, such as `gymLocationId`. */
  readonly auth: AuthSession<DuinToken>;
}

export async function createSession(context: AdapterContext): Promise<DuinSession> {
  const clientFor = (
    baseUrl: string,
    defaultHeaders: Readonly<Record<string, string>>,
    auth?: AuthSession<unknown>,
  ): HttpClient =>
    new HttpClient({
      baseUrl,
      adapterId: ADAPTER_ID,
      limiter: context.limiter,
      logger: context.logger,
      defaultHeaders,
      ...(auth === undefined ? {} : { auth }),
    });

  // The NetPulse client carries no session — obtaining a token cannot require
  // one — and only the eGym client gets the `AuthSession`. All the data tools
  // hit eGym, so NetPulse needs no auth once the login is done. Both share one
  // limiter.
  const http = clientFor(context.credentials["baseUrl"] ?? NETPULSE_URL, NETPULSE_HEADERS);
  const auth = new AuthSession(createAuthFlow(http), context, ADAPTER_ID);
  const egymHttp = clientFor(
    context.credentials["egymBaseUrl"] ?? EGYM_URL,
    { accept: "application/json" },
    auth,
  );

  return {
    http,
    egymHttp,
    auth,
    async healthcheck(): Promise<void> {
      // Signing in first, although the request below would do it anyway: asked
      // separately, a refused password is reported as a refused password rather
      // than as an endpoint that failed.
      //
      // Only the opt-ins response goes unread. A tool's shape changing should
      // surface from the tool somebody called, not as a server that will not
      // start — but the login and token shapes are checked here, because a
      // connector that cannot sign in has nothing to offer later either.
      await auth.token();
      await egymHttp.request("/mwa/api/users/v1.0/opt-ins");
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
