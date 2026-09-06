import { z } from "zod";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Wallapop's. Upstream fields are mapped into this shape
 * so that an upstream rename breaks one mapper instead of every consumer.
 */
export const listing = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  priceEur: z.number().nullable(),
  currency: z.string().default("EUR"),
  location: z.string().nullable(),
  url: z.string().url(),
  publishedAt: z.string().nullable(),
});

export type Listing = z.infer<typeof listing>;

export const searchListingsInput = z.object({
  query: z.string().min(1).describe("What to look for, e.g. 'bicicleta gravel'"),
  maxPriceEur: z.number().positive().optional().describe("Upper price bound in euros"),
  minPriceEur: z.number().positive().optional().describe("Lower price bound in euros"),
  latitude: z.number().min(-90).max(90).optional().describe("Search centre latitude"),
  longitude: z.number().min(-180).max(180).optional().describe("Search centre longitude"),
  limit: z.number().int().min(1).max(40).default(20).describe("Maximum listings to return"),
});

export const getListingInput = z.object({
  listingId: z.string().min(1).describe("Identifier returned by wallapop_search_listings"),
});
