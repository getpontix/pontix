import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, INSTANCE_FIELD, TOKEN_FIELD } from "./ids.js";
import { createSession, type LupaSession } from "./session.js";
import { findStoresTool } from "./tools/find-stores.js";
import { freshOffersTool } from "./tools/fresh-offers.js";
import { getProductTool } from "./tools/get-product.js";
import { getTicketTool } from "./tools/get-ticket.js";
import { listCouponsTool } from "./tools/list-coupons.js";
import { listTicketsTool } from "./tools/list-tickets.js";
import { searchProductsTool } from "./tools/search-products.js";

/**
 * Club Lupa connector.
 *
 * Reads the API of Lupa's own loyalty app (Konvergence), the way the owner's
 * app calls it. It is the app and not the online shop on purpose: the shop is
 * behind an F5 bot filter, which this project never works around, and the
 * app's API is plain nginx with no challenge, signing or attestation.
 *
 * Read-only. Coupon activation is a write and is not offered; neither are
 * sign-in, registration or the privacy settings.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<LupaSession>({
  id: ADAPTER_ID,
  displayName: "Club Lupa",
  homepage: "https://www.lupa.com",
  sourceKind: "private_api",
  category: "supermarket",
  country: "ES",
  // The anonymous endpoints were called live on 2026-12-10. The ticket and coupon
  // shapes come from the owner's own app traffic, and no call with a token has run.
  verifiedAt: "2026-12-10",
  credentials: {
    fields: [
      {
        name: TOKEN_FIELD,
        env: "PONTIX_LUPA_TOKEN",
        description:
          "The `token` header your own Club Lupa app sends (a JWT), captured once with an HTTPS proxy on your own device. Only the ticket and coupon tools need it",
        secret: true,
        required: false,
      },
      {
        name: INSTANCE_FIELD,
        env: "PONTIX_LUPA_INSTANCE_ID",
        description:
          "The `lbinstanceid` header the API hands out to a new caller. Saved by the connector itself; set it only to reuse your app's own",
        secret: false,
        required: false,
      },
    ],
  },
  tools: [searchProductsTool, getProductTool, findStoresTool, freshOffersTool, listTicketsTool, getTicketTool, listCouponsTool],
  createSession,
});
