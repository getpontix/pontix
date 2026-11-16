import { z } from "@pontix/core/adapter";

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

/**
 * The signed-in account holder.
 *
 * What is missing is deliberate: the avatar, gender and the terms flag are not
 * something a model asked "who am I on Wallapop" needs, and `last_name` is
 * empty on accounts that registered with a single name.
 */
export const profile = z.object({
  id: z.string(),
  /** The first name, or the public handle for an account that has none. */
  name: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  /** The last part of the account's public page, `es.wallapop.com/user/<webSlug>`. */
  webSlug: z.string().nullable(),
  /** An ISO-8601 UTC instant, from the epoch milliseconds Wallapop sends. */
  registeredAt: z.string().nullable(),
});

export type Listing = z.infer<typeof listing>;
export type Profile = z.infer<typeof profile>;
