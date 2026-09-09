import {
  AuthSession,
  HttpClient,
  defineAdapter,
  defineTool,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core";
import { createAuthFlow, type MercadonaToken } from "./auth.js";
import {
  ADAPTER_ID,
  getCustomerInput,
  listOrdersInput,
  toCustomer,
  toOrderPage,
} from "./schema.js";

/**
 * Mercadona connector — pilot adapter.
 *
 * Mercadona publishes no official API. This adapter talks to the endpoints the
 * storefront's own web client uses, on behalf of the user who owns the account,
 * read-only and rate limited. Those endpoints are undocumented and change
 * without notice: every mapper in `schema.ts` is load-bearing.
 */

const DEFAULT_BASE_URL = "https://tienda.mercadona.es/api";

interface MercadonaSession extends AdapterSession {
  readonly http: HttpClient;
  readonly auth: AuthSession<MercadonaToken>;
}

const getCustomer = defineTool<MercadonaSession, typeof getCustomerInput>({
  name: "get_customer",
  description:
    "Get the signed-in Mercadona account holder: name, email and the postal code the catalog is served for.",
  descriptions: { es: "Obtiene el titular de la cuenta: nombre, correo y el código postal para el que se sirve el catálogo." },
  input: getCustomerInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    const { customerId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/`);
    return toCustomer(payload);
  },
});

const listOrders = defineTool<MercadonaSession, typeof listOrdersInput>({
  name: "list_orders",
  description:
    "List the signed-in account's past Mercadona orders, newest first, one page at a time. Returns order id, date, status, total in euros and item count.",
  descriptions: { es: "Lista los pedidos anteriores de la cuenta, del más reciente al más antiguo, por páginas. Devuelve identificador, fecha, estado, total en euros y número de artículos." },
  input: listOrdersInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { customerId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>(`/customers/${customerId}/orders/`, {
      query: { page: input.page },
    });
    return toOrderPage(payload, input.page);
  },
});

export default defineAdapter<MercadonaSession>({
  id: ADAPTER_ID,
  displayName: "Mercadona",
  homepage: "https://tienda.mercadona.es",
  sourceKind: "private_api",
  category: "supermarket",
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

  async createSession(context: AdapterContext): Promise<MercadonaSession> {
    const shared = {
      baseUrl: context.credentials["baseUrl"] ?? DEFAULT_BASE_URL,
      adapterId: ADAPTER_ID,
      limiter: context.limiter,
      logger: context.logger,
      defaultHeaders: { accept: "application/json" },
    } as const;

    // Two clients, one limiter. The login client carries no session — an
    // authenticated client would need a token to obtain a token — but it still
    // goes through the same rate limiter, so politeness is not opt-out here.
    const auth = new AuthSession(createAuthFlow(new HttpClient(shared)), context, ADAPTER_ID);
    const http = new HttpClient({ ...shared, auth });

    return {
      http,
      auth,
      async healthcheck(): Promise<void> {
        // Proves the credentials work and the account is reachable. Deliberately
        // unparsed: a shape change should surface from a tool the user called,
        // not as a server that refuses to start.
        const { customerId } = await auth.token();
        await http.request(`/customers/${customerId}/`);
      },
      async close(): Promise<void> {
        // No persistent connection to release.
      },
    };
  },
});
