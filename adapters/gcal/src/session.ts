import { AuthSession, HttpClient, type AdapterContext, type AdapterSession } from "@conduit/core/adapter";
import { createAuthFlow, type GcalToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

/**
 * Scheme and host, no path — which is why it is an origin and not a URL: the
 * manifest appends `TOKEN_PATH` to it.
 *
 * Exported so `oauth.tokenUrl` is built from this rather than typed a second
 * time. The origin a client secret is sent to must be the same whether the
 * runtime refreshes a token or the panel obtains the first one.
 */
export const TOKEN_ORIGIN = "https://oauth2.googleapis.com";
const API_URL = "https://www.googleapis.com/calendar/v3";

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface GcalSession extends AdapterSession {
  readonly http: HttpClient;
  readonly auth: AuthSession<GcalToken>;
}

export async function createSession(context: AdapterContext): Promise<GcalSession> {
  const shared = {
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: { accept: "application/json" },
  } as const;

  // Two clients, one limiter, and two hosts: tokens come from
  // `oauth2.googleapis.com` and everything else from `www.googleapis.com`. The
  // token client carries no session — obtaining a token cannot require one —
  // but it is rate limited all the same.
  //
  // No base-URL credential, unlike the other connectors: the operator's three
  // credentials are all that this connector declares, and a field that decides
  // which host a client secret is sent to is not one to add for the sake of a
  // test. Tests stub `fetch` instead.
  const auth = new AuthSession(
    createAuthFlow(new HttpClient({ ...shared, baseUrl: TOKEN_ORIGIN })),
    context,
    ADAPTER_ID,
  );
  const http = new HttpClient({ ...shared, baseUrl: API_URL, auth });

  return {
    http,
    auth,
    async healthcheck(): Promise<void> {
      // Ask for the token first, so a refused credential is reported as one and
      // not as an endpoint that happens to be failing.
      //
      // One event from the primary calendar's event list, not the calendar
      // list: `calendarList.list` is authorised by the calendar-list scopes or
      // `calendar`/`calendar.readonly`, and `calendar.events` — the least an
      // operator needs to create an event — is none of them. A healthcheck that
      // demanded a scope the tools never use would keep a working connector
      // from starting. `events.list` accepts every scope the tools need.
      //
      // Deliberately unparsed: a shape change should surface from a tool the
      // user called, not as a server that refuses to start.
      await auth.token();
      await http.request("/calendars/primary/events", { query: { maxResults: 1 } });
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
