import { ConduitError, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID } from "../mappers.js";
import type { WallapopSession } from "../session.js";

export const searchListingsInput = z.object({
  query: z.string().min(1).describe("What to look for, e.g. 'bicicleta gravel'"),
  maxPriceEur: z.number().positive().optional().describe("Upper price bound in euros"),
  minPriceEur: z.number().positive().optional().describe("Lower price bound in euros"),
  latitude: z.number().min(-90).max(90).optional().describe("Search centre latitude"),
  longitude: z.number().min(-180).max(180).optional().describe("Search centre longitude"),
  limit: z.number().int().min(1).max(40).default(20).describe("Maximum listings to return"),
});

export const searchListings = defineTool<WallapopSession, typeof searchListingsInput>({
  name: "search_listings",
  description: "Search public Wallapop listings by free text, price range and location.",
  input: searchListingsInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute() {
    // TODO(pilot): capture the real request/response, add fixtures, then map
    // into `listing` from ../shapes.ts through a `mappers.json` definition.
    // Do not ship an unparsed passthrough.
    throw new ConduitError("not_supported", "search_listings is not implemented yet", {
      adapterId: ADAPTER_ID,
    });
  },
});
