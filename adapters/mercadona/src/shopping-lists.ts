import { PontixError, applyMapper, upstreamChanged, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import {
  shoppingList,
  shoppingListIndex,
  shoppingListItem,
  type ShoppingList,
  type ShoppingListIndex,
} from "./shapes.js";
import type { MercadonaSession } from "./session.js";

/**
 * Strict: the id becomes part of a request path. The ids seen are UUIDs, but
 * only the character set is relied on, so a different id scheme still works
 * while `..`, `/` or a query string never reach the path.
 */
export const LIST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Strict: the id is sent as `merca_code` and placed in a path. */
export const PRODUCT_ID = /^\d{1,10}$/;

export const listIdSchema = z
  .string()
  .regex(LIST_ID, "Letters, digits and dashes only, as returned by mercadona_list_shopping_lists")
  .describe("The list's `id`, from mercadona_list_shopping_lists.");

export const productIdSchema = z
  .string()
  .regex(PRODUCT_ID, "Digits only, as returned by mercadona_search_products")
  .describe("The product's `id`, from mercadona_search_products or mercadona_get_shopping_list.");

/** Validated again where the tool executes: `execute` is also called directly. */
export function assertListId(listId: string): void {
  if (!LIST_ID.test(listId)) {
    throw new PontixError("invalid_input", "listId must be a list id: letters, digits and dashes only.", {
      adapterId: ADAPTER_ID,
    });
  }
}

export function assertProductId(productId: string): void {
  if (!PRODUCT_ID.test(productId)) {
    throw new PontixError("invalid_input", "productId must be a product id: digits only.", { adapterId: ADAPTER_ID });
  }
}

/** The shopping lists index, mapped. An entry that does not match raises `upstream_changed`. */
export function toShoppingListIndex(payload: unknown): ShoppingListIndex {
  return shoppingListIndex.parse(applyMapper(MAPPERS, "shoppingListIndex", payload, ADAPTER_ID));
}

/** One list with its products, mapped. Reads both shapes the detail comes in: wrapped `items` and flat `products`. */
export function toShoppingList(payload: unknown): ShoppingList {
  const mapped = applyMapper(MAPPERS, "shoppingList", payload, ADAPTER_ID);
  const rows = Array.isArray(mapped["items"]) ? (mapped["items"] as Record<string, unknown>[]) : [];

  return shoppingList.parse({
    id: mapped["id"],
    name: mapped["name"],
    productCount: mapped["productCount"],
    items: rows.map((row) =>
      shoppingListItem.parse({
        productId: row["productId"],
        name: row["name"],
        packaging: row["packaging"],
        unitPrice: row["unitPrice"],
        referencePrice: row["referencePrice"],
        referenceFormat: row["referenceFormat"],
        recommendedQuantity: row["recommendedQuantity"],
        // Both conditions, as the store applies them: shown, and not marked
        // unavailable from some date on.
        available: row["published"] === true && row["unavailableFrom"] === null,
        url: row["url"],
      }),
    ),
  });
}

/** What every shopping list request carries: the language and the account's warehouse. */
export async function listsBase(session: MercadonaSession): Promise<{
  path: string;
  query: { lang: string; wh: string };
}> {
  const { customerId } = await session.auth.token();
  const wh = await session.warehouse();
  return { path: `/customers/${customerId}/shopping-lists/`, query: { lang: "es", wh } };
}

export async function fetchShoppingList(session: MercadonaSession, listId: string): Promise<ShoppingList> {
  const { path, query } = await listsBase(session);
  const payload = await session.http.requestJson<unknown>(`${path}${listId}/`, { query });
  return toShoppingList(payload);
}

/** The id of a list just created: the one field read from the `POST` answer. */
export function createdListId(payload: unknown): string {
  const id = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)["id"] : undefined;
  if (typeof id !== "string" || !LIST_ID.test(id)) {
    throw upstreamChanged(ADAPTER_ID, "The create shopping list response (the new id)", payload);
  }
  return id;
}
