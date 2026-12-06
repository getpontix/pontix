import { HttpClient, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

export const SITE_ORIGIN = "https://www.infojobs.net";

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface InfojobsSession extends AdapterSession {
  /** Anonymous: no cookies, no token. Every endpoint this connector reads is public. */
  readonly http: HttpClient;
}

export async function createSession(context: AdapterContext): Promise<InfojobsSession> {
  const http = new HttpClient({
    baseUrl: SITE_ORIGIN,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    // There is no login: anyone browsing infojobs.net reads these two endpoints
    // without an account. The site answers a request with no User-Agent at all
    // with a 456, so the one header sent besides `accept` is an ordinary browser
    // one. Nothing here defeats a challenge; it only declines to look like a
    // script that forgot to introduce itself.
    defaultHeaders: {
      accept: "application/json",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    },
  });

  return {
    http,
    async healthcheck(): Promise<void> {
      // Deliberately unparsed: a shape change should surface from a tool the
      // user called, not as a server that refuses to start.
      await http.request("/webapp/offers/search", { query: { keyword: "a", page: 1 } });
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
