import { defineAdapter } from "@conduit/core";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type GcalSession } from "./session.js";

/**
 * Google Calendar connector.
 *
 * The first `official_api` connector in this repository: Google publishes the
 * API, its schema and its terms, so nothing here is guessed from an app's
 * traffic. It is also meant to be the first one that writes, which is why its
 * tools are gated per module — see `--allow-writes`.
 *
 * Authentication is an OAuth2 refresh-token exchange with no browser step at
 * runtime. conduit cannot ship an OAuth client (the repository is public, so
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
  // No `verifiedAt` either: no live account has confirmed anything yet.
  credentials: {
    fields: [
      {
        name: "clientId",
        env: "CONDUIT_GCAL_CLIENT_ID",
        description: "OAuth client id of your own Google Cloud project",
        secret: false,
        required: true,
      },
      {
        name: "clientSecret",
        env: "CONDUIT_GCAL_CLIENT_SECRET",
        description: "OAuth client secret of that same project",
        secret: true,
        required: true,
      },
      {
        name: "refreshToken",
        env: "CONDUIT_GCAL_REFRESH_TOKEN",
        description:
          "Refresh token you obtained for that client. Expires after 7 days while the project is in Testing.",
        secret: true,
        required: true,
      },
    ],
  },
  // Empty until `gcal_list_events` and `gcal_create_event` land. The module
  // still signs in and passes its healthcheck, which is what this slice proves.
  tools: [],
  createSession,
});
