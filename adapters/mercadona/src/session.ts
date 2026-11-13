import {
  AuthSession,
  HttpClient,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core/adapter";
import { createAuthFlow, type MercadonaToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

const DEFAULT_BASE_URL = "https://tienda.mercadona.es/api";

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
}
