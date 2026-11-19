import { z } from "@pontix/core/adapter";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Wallapop's. Upstream fields are mapped into this shape
 * so that an upstream rename breaks one mapper instead of every consumer.
 */
/**
 * One ad in a search result.
 *
 * It carries what a buyer weighs, and not the seller's account, the photos or
 * Wallapop's ranking internals (bump, taxonomy, favourite flags). Data
 * minimization: no seller id, no postal code and no coordinates in any output;
 * the distance from the caller's own centre is all the position a buyer needs.
 */
export const listing = z.object({
  id: z.string(),
  title: z.string(),
  /** Cut to `DESCRIPTION_LIMIT` characters, ending in an ellipsis when it was. `get_listing` has all of it. */
  description: z.string().nullable(),
  /** In `currency`; null when the ad carried no price at all. */
  price: z.number().nullable(),
  currency: z.string().nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  /**
   * Straight-line kilometres from the search centre, to one decimal. Null
   * unless the search had coordinates, and when the ad has none. It is not a
   * driving distance, and Wallapop's own coordinates for an ad can be approximate.
   */
  distanceKm: z.number().nullable(),
  /** Null when Wallapop did not say, never a guess. */
  reserved: z.boolean().nullable(),
  /** True only when the item can be shipped and the seller allows shipping. */
  shippingAllowed: z.boolean().nullable(),
  url: z.string().url(),
  createdAt: z.string().nullable(),
  modifiedAt: z.string().nullable(),
});

/** One page of a search. The counts describe this call, not the whole market. */
export const listingSearch = z.object({
  /** How many listings are in `listings`. */
  returned: z.number().int(),
  /** Listings Wallapop sent on this page that `limit` cut off. They are not on the next page either. */
  omittedByLimit: z.number().int(),
  /** Whether Wallapop offered a next page. Follow it with `nextPageToken`. */
  hasMore: z.boolean(),
  /** Opaque; pass it back as `pageToken`, with the same query. Null on the last page. */
  nextPageToken: z.string().nullable(),
  listings: z.array(listing),
});

/** One ad the account has saved to its favourites. */
export const favorite = z.object({
  id: z.string(),
  title: z.string(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  sellerId: z.string().nullable(),
  sellerName: z.string().nullable(),
  /** The medium-size photo, or null for an ad without one. */
  imageUrl: z.string().nullable(),
  /** True only when the item can be shipped and the seller allows shipping. */
  shippingAllowed: z.boolean().nullable(),
  url: z.string().url(),
});

/** The account's favourites, first page, newest first. */
export const favoriteList = z.object({
  returned: z.number().int(),
  favorites: z.array(favorite),
});

/** The outcome of adding or removing a favourite. */
export const favoriteChange = z.object({
  itemId: z.string(),
  /** The state the ad is in now: true after an add, false after a remove. */
  favorited: z.boolean(),
});

/** One ad in full. */
export const listingDetail = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  shippingAllowed: z.boolean().nullable(),
  /** Wallapop's one-line summary, such as "Como nuevo · Sony · Negro". */
  characteristics: z.string().nullable(),
  url: z.string().url(),
  modifiedAt: z.string().nullable(),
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
export type ListingSearch = z.infer<typeof listingSearch>;
export type Favorite = z.infer<typeof favorite>;
export type FavoriteList = z.infer<typeof favoriteList>;
export type FavoriteChange = z.infer<typeof favoriteChange>;
export type ListingDetail = z.infer<typeof listingDetail>;
export type Profile = z.infer<typeof profile>;
