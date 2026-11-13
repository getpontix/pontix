import { defineAdapter } from "@conduit/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type MercadonaSession } from "./session.js";
import { getCustomer } from "./tools/get-customer.js";
import { listOrders } from "./tools/list-orders.js";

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
  category: "supermarket",
  // Mercadona sells in Spain and Portugal, but the Portuguese business runs on
  // its own storefront and its own accounts; these endpoints are the Spanish
  // one, so this is the country the connector actually reaches.
  country: "ES",
  credentials: {
    fields: [
      {
        name: "email",
        env: "CONDUIT_MERCADONA_EMAIL",
        description: "Email of your own Mercadona account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "CONDUIT_MERCADONA_PASSWORD",
        description: "Password of your own Mercadona account",
        secret: true,
        required: true,
      },
      {
        // Declared rather than read from process.env, because an adapter must
        // only ever see the environment it asked for. Exists so the connector
        // can be driven end to end against a local stub instead of the live
        // service, which the adapter guide forbids tests from touching.
        name: "baseUrl",
        env: "CONDUIT_MERCADONA_BASE_URL",
        description: "Override the API base URL. For testing against a stub only.",
        secret: false,
        required: false,
      },
    ],
  },
  tools: [getCustomer, listOrders],
  createSession,
});
