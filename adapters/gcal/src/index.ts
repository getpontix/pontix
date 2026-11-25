import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { TOKEN_PATH } from "./auth.js";
import { createSession, TOKEN_ORIGIN, type GcalSession } from "./session.js";
import { createEvent } from "./tools/create-event.js";
import { deleteEvent } from "./tools/delete-event.js";
import { listEvents } from "./tools/list-events.js";

/**
 * Google Calendar connector.
 *
 * The first `official_api` connector in this repository: Google publishes the
 * API, its schema and its terms, so nothing here is guessed from an app's
 * traffic. It is also meant to be the first one that writes, which is why its
 * tools are gated per module — see `--allow-writes`.
 *
 * Authentication is an OAuth2 refresh-token exchange with no browser step at
 * runtime. pontix cannot ship an OAuth client (the repository is public, so
 * its secret would not be one), so every operator creates their own Google
 * Cloud project and brings the client id, the client secret and a refresh
 * token. A project left in "Testing" issues refresh tokens that expire after 7
 * days; the sign-in says so when that happens.
 *
 * This file is the manifest and nothing else.
 */
export default defineAdapter<GcalSession>({
  id: ADAPTER_ID,
  displayName: "Google Calendar",
  homepage: "https://calendar.google.com",
  sourceKind: "official_api",
  category: "calendar",
  // No `country`, deliberately: Google Calendar is not national, and absent is
  // the real answer here rather than a gap to fill.
  //
  // Every field name in mappers.json was confirmed by `pontix capture gcal`
  // against a live account on 2026-11-11, and `capture --write` then collapsed
  // nothing: each candidate list already held exactly one documented spelling.
  // That is one account, one calendar, one window and one time zone.
  verifiedAt: "2026-11-11",
  credentials: {
    fields: [
      {
        name: "clientId",
        env: "PONTIX_GCAL_CLIENT_ID",
        description: "OAuth client id of your own Google Cloud project",
        secret: false,
        required: true,
      },
      {
        name: "clientSecret",
        env: "PONTIX_GCAL_CLIENT_SECRET",
        description: "OAuth client secret of that same project",
        secret: true,
        required: true,
      },
      {
        name: "refreshToken",
        env: "PONTIX_GCAL_REFRESH_TOKEN",
        description:
          "Refresh token you obtained for that client. Expires after 7 days while the project is in Testing.",
        secret: true,
        required: true,
        // Signing in stores it; the client id and secret above are typed.
        setBy: "login",
      },
    ],
  },
  oauth: {
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    // Composed from the two places that already own its halves: `session.ts`
    // holds the origin the runtime sends a client secret to, `auth.ts` holds the
    // path it posts to. Neither is spelled a second time here.
    tokenUrl: `${TOKEN_ORIGIN}${TOKEN_PATH}`,
    // The least scope that can both list and create events. `calendarList.list`
    // is deliberately out of its reach — see `session.ts` for why that is fine.
    scopes: ["https://www.googleapis.com/auth/calendar.events"],
    clientIdField: "clientId",
    clientSecretField: "clientSecret",
    refreshTokenField: "refreshToken",
    // Google's installed-app documentation says a refresh token is always
    // returned for an installed application, so this is not what makes the
    // first grant work. It is here for the grant after that: re-authorizing
    // every 7 days means consenting to a grant that already exists, and
    // `consent` is what the same documentation names for getting a fresh
    // refresh token in that case. The cost is one extra screen; the cost of
    // being wrong is a sign-in that silently returns no refresh token.
    extraAuthorizationParams: { prompt: "consent" },
  },
  // `createEvent` and `deleteEvent` write. Each is `readOnly: false`, so the
  // runtime leaves it unregistered unless the operator passes `--allow-writes`.
  tools: [listEvents, createEvent, deleteEvent],
  createSession,
});
