import { z } from "@pontix/core/adapter";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Mercadona's, and they are deliberately **not** data.
 * A mapper may change where a value is read from; it may not change what a tool
 * promises, so this contract stays in code and validates every mapped result.
 */
export const customer = z.object({
  id: z.string(),
  email: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  postalCode: z.string().nullable(),
});

export const order = z.object({
  id: z.string(),
  /** Exactly as reported upstream — no timezone guessing on our side. */
  placedAt: z.string().nullable(),
  status: z.string().nullable(),
  totalEur: z.number().nullable(),
  itemCount: z.number().nullable(),
});

export const orderPage = z.object({
  orders: z.array(order),
  page: z.number().int(),
  hasMore: z.boolean(),
});

export type Customer = z.infer<typeof customer>;
export type Order = z.infer<typeof order>;
export type OrderPage = z.infer<typeof orderPage>;

/** A catalog product, cut down to what choosing and adding it needs. */
export const product = z.object({
  id: z.string(),
  name: z.string().nullable(),
  packaging: z.string().nullable(),
  unitPrice: z.number().nullable(),
  /** Price per litre, kilo or other reference unit, with `referenceFormat` naming it. */
  referencePrice: z.number().nullable(),
  referenceFormat: z.string().nullable(),
  unitName: z.string().nullable(),
  isBulk: z.boolean(),
  /** Published and not marked unavailable: can it be put in the cart now. */
  available: z.boolean(),
  thumbnail: z.string().nullable(),
  url: z.string().nullable(),
});

export const searchResult = z.object({
  /** Hits the service found; may exceed `products.length`, which honours the limit. */
  total: z.number().int(),
  products: z.array(product),
});

export type Product = z.infer<typeof product>;
export type SearchResult = z.infer<typeof searchResult>;

export const cartLine = z.object({
  productId: z.string(),
  name: z.string().nullable(),
  packaging: z.string().nullable(),
  /** Bulk products carry up to two decimals (kilos). */
  quantity: z.number(),
  unitPrice: z.number().nullable(),
  thumbnail: z.string().nullable(),
});

export const cart = z.object({
  id: z.string(),
  /** Changes with every write; sent back to say which cart the change is made on. */
  version: z.number().nullable(),
  totalEur: z.number().nullable(),
  /** Number of different products, as the store counts them. */
  count: z.number().nullable(),
  lines: z.array(cartLine),
});

export type Cart = z.infer<typeof cart>;

/** A saved shopping list as the index shows it: no products, only how many. */
export const shoppingListSummary = z.object({
  id: z.string(),
  name: z.string().nullable(),
  productCount: z.number().nullable(),
});

export const shoppingListIndex = z.object({
  lists: z.array(shoppingListSummary),
});

/** A product in a shopping list: the catalog fields search returns, plus the suggested amount. */
export const shoppingListItem = z.object({
  productId: z.string(),
  name: z.string().nullable(),
  packaging: z.string().nullable(),
  unitPrice: z.number().nullable(),
  referencePrice: z.number().nullable(),
  referenceFormat: z.string().nullable(),
  /** What the store proposes to buy when the list goes into the cart. */
  recommendedQuantity: z.number().nullable(),
  /** Published and not marked unavailable: can it be put in the cart now. */
  available: z.boolean(),
  url: z.string().nullable(),
});

export const shoppingList = z.object({
  id: z.string(),
  name: z.string().nullable(),
  productCount: z.number().nullable(),
  items: z.array(shoppingListItem),
});

export type ShoppingListSummary = z.infer<typeof shoppingListSummary>;
export type ShoppingListIndex = z.infer<typeof shoppingListIndex>;
export type ShoppingListItem = z.infer<typeof shoppingListItem>;
export type ShoppingList = z.infer<typeof shoppingList>;
