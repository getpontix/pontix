import { z } from "@conduit/core/adapter";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not the service's, and deliberately **not** data: they are
 * what the tools promise, so a mapper may change where a value is read from but
 * never what a caller receives. Every mapped result is validated against them.
 *
 * Only the fields the model actually needs. Never forward a raw upstream
 * payload — it is somebody's personal data, and it is a contract you did not
 * write and cannot keep.
 */
export const searchItem = z.object({
  id: z.string(),
  title: z.string(),
  priceEur: z.number().nullable(),
  url: z.string().url(),
});

export const searchPage = z.object({
  items: z.array(searchItem),
});

export type SearchItem = z.infer<typeof searchItem>;
export type SearchPage = z.infer<typeof searchPage>;
