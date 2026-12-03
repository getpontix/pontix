import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type MercadonaSession } from "./session.js";
import { addToCart } from "./tools/add-to-cart.js";
import { addToShoppingList } from "./tools/add-to-shopping-list.js";
import { createShoppingList } from "./tools/create-shopping-list.js";
import { deleteShoppingList } from "./tools/delete-shopping-list.js";
import { getCart } from "./tools/get-cart.js";
import { getCustomer } from "./tools/get-customer.js";
import { getShoppingList } from "./tools/get-shopping-list.js";
import { listOrders } from "./tools/list-orders.js";
import { listShoppingLists } from "./tools/list-shopping-lists.js";
import { removeFromCart } from "./tools/remove-from-cart.js";
import { removeFromShoppingList } from "./tools/remove-from-shopping-list.js";
import { searchProducts } from "./tools/search-products.js";

/**
 * Mercadona connector — pilot adapter.
 *
 * Mercadona publishes no official API. This adapter talks to the endpoints the
 * storefront's own web client uses, on behalf of the user who owns the account,
 * read-only and rate limited. Those endpoints are undocumented and change
 * without notice: every mapper in `schema.ts` is load-bearing.
 */
export default defineAdapter<MercadonaSession>({
  id: ADAPTER_ID,
  displayName: "Mercadona",
  homepage: "https://tienda.mercadona.es",
  sourceKind: "private_api",
  // Confirmed with a capture run and live calls (search, cart read and write)
  // against the maintainer's own account.
  verifiedAt: "2026-11-30",
  category: "supermarket",
  // Mercadona sells in Spain and Portugal, but the Portuguese business runs on
  // its own storefront and its own accounts; these endpoints are the Spanish
  // one, so this is the country the connector actually reaches.
  country: "ES",
  credentials: {
    fields: [
      {
        name: "refreshToken",
        env: "PONTIX_MERCADONA_REFRESH_TOKEN",
        description:
          "Session of your own Mercadona account. Obtain it by signing in with the browser: `pontix login mercadona`.",
        secret: true,
        required: true,
        // Signing in stores it; the panel offers no box to paste one into.
        setBy: "login",
      },
      {
        // Declared rather than read from process.env, because an adapter must
        // only ever see the environment it asked for. Exists so the connector
        // can be driven end to end against a local stub instead of the live
        // service, which the adapter guide forbids tests from touching.
        name: "baseUrl",
        env: "PONTIX_MERCADONA_BASE_URL",
        description: "Override the API base URL. For testing against a stub only.",
        secret: false,
        required: false,
        testOnly: true,
      },
    ],
  },
  // The password login needs a reCAPTCHA token only a browser can mint, so the
  // person signs in on the storefront themselves and Pontix keeps the one field
  // it needs from the answer: the refresh token the web client itself receives
  // from `POST /api/auth/tokens/` (web bundle v10255, 2026-11-26). Data, not
  // code: nothing of this adapter runs in the browser.
  browserLogin: {
    startUrl: "https://tienda.mercadona.es/",
    capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
  },
  tools: [getCustomer, listOrders, searchProducts, getCart, addToCart, removeFromCart, listShoppingLists, getShoppingList, createShoppingList, addToShoppingList, removeFromShoppingList, deleteShoppingList],
  createSession,
});
