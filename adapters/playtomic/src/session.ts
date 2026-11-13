import {
  AuthSession,
  HttpClient,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core/adapter";
import { createAuthFlow, type PlaytomicToken } from "./auth.js";
import { ADAPTER_ID } from "./mappers.js";

const DEFAULT_BASE_URL = "https://api.app.playtomic.io";

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools — the other way round would be
 * a cycle.
 */
export interface PlaytomicSession extends AdapterSession {
  readonly http: HttpClient;
  readonly auth: AuthSession<PlaytomicToken>;
}

export async function createSession(context: AdapterContext): Promise<PlaytomicSession> {
  const shared = {
    baseUrl: context.credentials["baseUrl"] ?? DEFAULT_BASE_URL,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: { accept: "application/json" },
  } as const;

  // Two clients, one limiter. The auth client carries no session — obtaining a
  // token cannot require one — but it is rate limited all the same.
  const auth = new AuthSession(createAuthFlow(new HttpClient(shared)), context, ADAPTER_ID);
  const http = new HttpClient({ ...shared, auth });

  return {
    http,
    auth,
    async healthcheck(): Promise<void> {
      // Proves the credentials work. Deliberately unparsed: a shape change
      // should surface from a tool the user called, not as a server that
      // refuses to start.
      await auth.token();
      await http.request("/v2/users/me");
    },
    async close(): Promise<void> {
      // No persistent connection to release.
    },
  };
}
