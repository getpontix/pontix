import { z } from "zod";
import {
  HttpClient,
  defineAdapter,
  defineTool,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core";

/**
 * Copy this folder to `adapters/<service>` and replace every EXAMPLE marker.
 * Read docs/adapter-guide.md before you start.
 */

interface TemplateSession extends AdapterSession {
  readonly http: HttpClient;
}

const searchInput = z.object({
  query: z.string().min(1).describe("Free-text search terms"),
  limit: z.number().int().min(1).max(50).default(20).describe("Maximum results to return"),
});

/** Only the fields the model actually needs. Never forward raw upstream payloads. */
const searchItem = z.object({
  id: z.string(),
  title: z.string(),
  priceEur: z.number().nullable(),
  url: z.string().url(),
});

const searchItems = defineTool<TemplateSession, typeof searchInput>({
  name: "search_items",
  description: "EXAMPLE — search items in the service catalog.",
  input: searchInput,
  readOnly: true,
  cacheTtlMs: 60_000,
  async execute(session, input) {
    const payload = await session.http.requestJson<unknown>("/v1/search", {
      query: { q: input.query, limit: input.limit },
    });
    // Parsing here is what turns a silent upstream change into a clear error.
    return z.object({ items: z.array(searchItem) }).parse(payload);
  },
});

export default defineAdapter<TemplateSession>({
  id: "template",
  displayName: "EXAMPLE Service",
  homepage: "https://example.com",
  sourceKind: "official_api",
  category: "other",
  credentials: {
    fields: [
      {
        name: "apiKey",
        env: "CONDUIT_TEMPLATE_API_KEY",
        description: "API key issued by the service",
        secret: true,
        required: true,
      },
    ],
  },
  tools: [searchItems],

  async createSession(context: AdapterContext): Promise<TemplateSession> {
    const http = new HttpClient({
      baseUrl: "https://api.example.com",
      adapterId: "template",
      limiter: context.limiter,
      logger: context.logger,
      // A static API key needs no session: there is nothing to expire, renew
      // or recover. Any service that issues a *token* from credentials must go
      // through `AuthFlow`/`AuthSession` instead — see `adapters/mercadona`.
      defaultHeaders: {
        authorization: `Bearer ${context.credentials["apiKey"] ?? ""}`,
        accept: "application/json",
      },
    });

    return {
      http,
      async healthcheck(): Promise<void> {
        await http.request("/v1/ping");
      },
      async close(): Promise<void> {
        // Nothing to release for a plain HTTP session.
      },
    };
  },
});
