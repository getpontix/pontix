import { HttpClient, type AdapterContext, type AdapterSession } from "@conduit/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface TemplateSession extends AdapterSession {
  readonly http: HttpClient;
}

export async function createSession(context: AdapterContext): Promise<TemplateSession> {
  const http = new HttpClient({
    baseUrl: "https://api.example.com",
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    // A static API key needs no session: there is nothing to expire, renew or
    // recover. Any service that issues a *token* from credentials must go
    // through `AuthFlow`/`AuthSession` instead, with the login response read
    // through `mappers.json` like every other response — see
    // `adapters/playtomic/src/auth.ts`.
    defaultHeaders: {
      authorization: `Bearer ${context.credentials["apiKey"] ?? ""}`,
      accept: "application/json",
    },
  });

  return {
    http,
    async healthcheck(): Promise<void> {
      // Proves the credentials work. Deliberately unparsed: a shape change
      // should surface from a tool the user called, not as a server that
      // refuses to start.
      await http.request("/v1/ping");
    },
    async close(): Promise<void> {
      // Nothing to release for a plain HTTP session.
    },
  };
}
