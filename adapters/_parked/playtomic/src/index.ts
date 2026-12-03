import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type PlaytomicSession } from "./session.js";
import { getPlayer } from "./tools/get-player.js";
import { listMatchPlayers } from "./tools/list-match-players.js";
import { listUpcomingMatches } from "./tools/list-upcoming-matches.js";
import { searchOpenMatches } from "./tools/search-open-matches.js";

/**
 * Playtomic connector.
 *
 * Playtomic publishes no official API. This adapter talks to the endpoints its
 * own app uses, on behalf of the account holder, read-only and rate limited.
 * They are undocumented and change without notice.
 *
 * It is also the first connector to exercise the *proactive* half of the
 * authentication lifecycle: the login publishes an expiry and the service
 * offers a renewal endpoint, so `@pontix/core` renews before a request fails
 * instead of recovering after one is rejected.
 *
 * This file is the manifest and nothing else — what the connector is, what it
 * needs, and what it offers. Each tool is a file in `tools/`, holding its own
 * input schema, its descriptions and the transform only it uses, because a tool
 * is the unit somebody adds.
 */
export default defineAdapter<PlaytomicSession>({
  id: ADAPTER_ID,
  displayName: "Playtomic",
  homepage: "https://playtomic.io",
  sourceKind: "private_api",
  category: "sport",
  // No `country`, deliberately. Playtomic is one account and one API across a
  // dozen countries, and the tools here search by coordinates rather than by
  // market. Declaring `ES` because the author plays in Spain would be a fact
  // about the author, and the first catalogue that filtered by country would
  // hide a working connector from everybody else.
  //
  // Every field name in mappers.json was confirmed by a capture run against a
  // live account with a real booked match.
  verifiedAt: "2026-09-08",
  credentials: {
    fields: [
      {
        name: "email",
        env: "PONTIX_PLAYTOMIC_EMAIL",
        description: "Email of your own Playtomic account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "PONTIX_PLAYTOMIC_PASSWORD",
        description: "Password of your own Playtomic account",
        secret: true,
        required: true,
      },
      {
        // Declared rather than read from process.env, because an adapter must
        // only see the environment it asked for. Exists so the connector can be
        // driven against a stub, which is where its tests point it.
        name: "baseUrl",
        env: "PONTIX_PLAYTOMIC_BASE_URL",
        description:
          "Override the API base URL. Testing only — it decides which host your credentials are sent to.",
        secret: false,
        required: false,
        testOnly: true,
      },
    ],
  },
  tools: [getPlayer, listUpcomingMatches, listMatchPlayers, searchOpenMatches],
  createSession,
});
