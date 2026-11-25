import { defineAdapter } from "@pontix/core/adapter";
import { buildAuthContext } from "./auth-context.js";
import { CLIENT_ID, TOKEN_PATH } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, TOKEN_ORIGIN, type WallapopSession } from "./session.js";
import { getListing } from "./tools/get-listing.js";
import { addFavorite } from "./tools/add-favorite.js";
import { getProfile } from "./tools/get-profile.js";
import { listFavorites } from "./tools/list-favorites.js";
import { removeFavorite } from "./tools/remove-favorite.js";
import { searchListings } from "./tools/search-listings.js";

/**
 * Wallapop connector.
 *
 * Wallapop publishes no official API. This adapter talks to the endpoints the
 * mobile app uses, on behalf of the user who owns the account, read-only and
 * rate limited. Those endpoints are undocumented and change without notice, so
 * every field name belongs in `mappers.json` rather than in code.
 *
 * Authentication is Keycloak OIDC (Authorization Code + PKCE) for the app's own
 * public client, `ios`. With `offline_access` the refresh token does not
 * expire, so there is no browser step at runtime: `pontix login wallapop`
 * signs in once, in a browser, and stores the refresh token as a credential.
 * The app's redirect is a custom scheme, which is why that login drives a
 * browser instead of the panel's HTTP callback.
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
  // The token response and the users/me field names were confirmed against a
  // real account on 2026-11-16: one account, one capture. The search and item
  // detail shapes, and the price and paging parameters, were captured and
  // confirmed live on 2026-11-18, anonymously.
  verifiedAt: "2026-11-18",
  credentials: {
    fields: [
      {
        name: "refreshToken",
        env: "PONTIX_WALLAPOP_REFRESH_TOKEN",
        description: "Refresh token for your Wallapop account. Obtain it with `pontix login wallapop`.",
        secret: true,
        required: true,
        // Signing in stores it; the panel offers no box to paste one into.
        setBy: "login",
      },
    ],
  },
  oauth: {
    authorizationUrl: `${TOKEN_ORIGIN}/realms/wallapop-internal/protocol/openid-connect/auth`,
    // Composed from the two places that own its halves, as in the gcal connector.
    tokenUrl: `${TOKEN_ORIGIN}${TOKEN_PATH}`,
    scopes: ["openid", "offline_access"],
    // A literal public client id: it is the mobile app's, not one the operator
    // registers, so there is no credential field for it and no secret.
    clientId: CLIENT_ID,
    refreshTokenField: "refreshToken",
    redirectUri: "com.wallapop://callback",
    // Wallapop's realm refuses an authorize request without `authContext`; the
    // builder explains what it is and why it is synthetic. It is generated here,
    // at module load, so each `pontix login` process sends its own device and
    // session. `ui_locales` mirrors the app's own request.
    extraAuthorizationParams: {
      authContext: buildAuthContext(),
      ui_locales: "es-ES",
    },
  },
  tools: [getProfile, searchListings, getListing, listFavorites, addFavorite, removeFavorite],
  createSession,
});
