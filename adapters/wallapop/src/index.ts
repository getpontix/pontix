import {
  ConduitError,
  HttpClient,
  defineAdapter,
  defineTool,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core";
import { getListingInput, searchListingsInput } from "./schema.js";

/**
 * Wallapop connector — stub. `adapters/mercadona` is the pilot.
 *
 * Wallapop publishes no official API. This adapter talks to the endpoints the
 * web client uses, on behalf of the user who owns the account, read-only and
 * rate limited. Those endpoints are undocumented and change without notice:
 * treat every mapper here as load-bearing and cover it with fixture tests.
 */

const ADAPTER_ID = "wallapop";

interface WallapopSession extends AdapterSession {
  readonly http: HttpClient;
}

const searchListings = defineTool<WallapopSession, typeof searchListingsInput>({
  name: "search_listings",
  description: "Search public Wallapop listings by free text, price range and location.",
  input: searchListingsInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute() {
    // TODO(pilot): capture the real request/response, add fixtures, then map
    // into `listing` from ./schema.ts. Do not ship an unparsed passthrough.
    throw new ConduitError("not_supported", "search_listings is not implemented yet", {
      adapterId: ADAPTER_ID,
    });
  },
});

const getListing = defineTool<WallapopSession, typeof getListingInput>({
  name: "get_listing",
  description: "Fetch the full detail of a single Wallapop listing by id.",
  input: getListingInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute() {
    throw new ConduitError("not_supported", "get_listing is not implemented yet", {
      adapterId: ADAPTER_ID,
    });
  },
});

export default defineAdapter<WallapopSession>({
  id: ADAPTER_ID,
  displayName: "Wallapop",
  homepage: "https://es.wallapop.com",
  sourceKind: "private_api",
  category: "marketplace",
  credentials: {
    fields: [
      {
        name: "email",
        env: "CONDUIT_WALLAPOP_EMAIL",
        description: "Email of your own Wallapop account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "CONDUIT_WALLAPOP_PASSWORD",
        description: "Password of your own Wallapop account",
        secret: true,
        required: true,
      },
    ],
  },
  tools: [searchListings, getListing],

  async createSession(context: AdapterContext): Promise<WallapopSession> {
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
  },
});
