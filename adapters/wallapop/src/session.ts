import { HttpClient, type AdapterContext, type AdapterSession } from "@conduit/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/** What every tool in this connector is handed. See the built connectors. */
export interface WallapopSession extends AdapterSession {
  readonly http: HttpClient;
}

export async function createSession(context: AdapterContext): Promise<WallapopSession> {
  const http = new HttpClient({
    baseUrl: "https://api.wallapop.com",
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: { accept: "application/json" },
  });

  return {
    http,
    async healthcheck(): Promise<void> {
      // TODO(pilot): replace with a real authenticated call once login works.
      context.logger.warn("wallapop adapter is a stub; no upstream call performed");
    },
    async close(): Promise<void> {
      // No persistent connection yet.
    },
  };
}
