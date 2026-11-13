import { z } from "@conduit/core/adapter";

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
