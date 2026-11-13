import { defineAdapter } from "@conduit/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type WallapopSession } from "./session.js";
import { getListing } from "./tools/get-listing.js";
import { searchListings } from "./tools/search-listings.js";

/**
 * Wallapop connector — stub. `adapters/playtomic` is the worked example.
 *
 * Wallapop publishes no official API. This adapter talks to the endpoints the
 * web client uses, on behalf of the user who owns the account, read-only and
 * rate limited. Those endpoints are undocumented and change without notice, so
 * every field name belongs in a `mappers.json` definition rather than in code —
 * the login's included.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<WallapopSession>({
  id: ADAPTER_ID,
  displayName: "Wallapop",
  homepage: "https://es.wallapop.com",
  sourceKind: "private_api",
  category: "marketplace",
  // Wallapop also runs in Italy and Portugal, but each on its own marketplace
  // with its own listings, and the endpoints below are the Spanish one.
  country: "ES",
  credentials: {
    fields: [
      {
        name: "email",
        env: "CONDUIT_WALLAPOP_EMAIL",
        description: "Email of your own Wallapop account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "CONDUIT_WALLAPOP_PASSWORD",
        description: "Password of your own Wallapop account",
        secret: true,
        required: true,
      },
    ],
  },
  tools: [searchListings, getListing],
  createSession,
});
