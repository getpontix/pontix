import {
  AuthSession,
  HttpClient,
  upstreamChanged,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core/adapter";
import { createAuthFlow, type MercadonaToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

const DEFAULT_BASE_URL = "https://tienda.mercadona.es/api";
/** The catalog search lives on its own host and answers without a session. */
const SEARCH_BASE_URL = "https://tornillos.mercadona.es";
/** Header on every authenticated `/api` answer naming the warehouse the account is served from. */
const WAREHOUSE_HEADER = "x-customer-wh";

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface MercadonaSession extends AdapterSession {
  readonly http: HttpClient;
  readonly auth: AuthSession<MercadonaToken>;
  /**
   * No token, no session: the catalog search is public. Same limiter as `http`.
   * Its base URL is fixed on purpose: `baseUrl` overrides the account host only.
   */
  readonly searchHttp: HttpClient;
  /**
   * The warehouse the account is served from, as the service reports it (a
   * numeric string such as "4045"). Read once per session from the headers of an
   * authenticated answer; search needs it because prices and stock are per warehouse.
   */
  warehouse(): Promise<string>;
}

export async function createSession(context: AdapterContext): Promise<MercadonaSession> {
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
    const searchHttp = new HttpClient({
      ...shared,
      baseUrl: SEARCH_BASE_URL,
      defaultHeaders: { ...shared.defaultHeaders, origin: "https://tienda.mercadona.es" },
    });

    let warehouse: Promise<string> | undefined;
    async function readWarehouse(): Promise<string> {
      const { customerId } = await auth.token();
      // The cart is the cheapest authenticated read that is certain to exist for
      // every account; only its headers are used.
      const response = await http.request(`/customers/${customerId}/cart/`);
      const value = response.headers.get(WAREHOUSE_HEADER);
      if (value === null || value.trim() === "") {
        throw upstreamChanged(ADAPTER_ID, `The cart response (the ${WAREHOUSE_HEADER} header)`, {});
      }
      return value.trim();
    }

    return {
      http,
      auth,
      searchHttp,
      warehouse(): Promise<string> {
        warehouse ??= readWarehouse().catch((error: unknown) => {
          // A failure is not remembered: the next call retries.
          warehouse = undefined;
          throw error;
        });
        return warehouse;
      },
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
}
