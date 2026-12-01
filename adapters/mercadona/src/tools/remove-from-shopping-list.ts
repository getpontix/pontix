import { defineTool, z } from "@pontix/core/adapter";
import {
  assertListId,
  assertProductId,
  fetchShoppingList,
  listIdSchema,
  listsBase,
  productIdSchema,
} from "../shopping-lists.js";
import type { MercadonaSession } from "../session.js";

export const removeFromShoppingListInput = z.object({ listId: listIdSchema, productId: productIdSchema });

export const removeFromShoppingList = defineTool<MercadonaSession, typeof removeFromShoppingListInput>({
  name: "remove_from_shopping_list",
  description:
    "WRITES to your Mercadona shopping lists: removes one product from a saved list. Takes the list id (from " +
    "mercadona_list_shopping_lists) and the product id (from mercadona_get_shopping_list). It does not touch the cart " +
    "and never places an order or pays. Returns the list after the change, in the same shape as mercadona_get_shopping_list.",
  descriptions: {
    es:
      "ESCRIBE en tus listas de la compra de Mercadona: quita un producto de una lista guardada. Recibe el identificador " +
      "de la lista (el de mercadona_list_shopping_lists) y el del producto (el de mercadona_get_shopping_list). No toca el " +
      "carrito y nunca realiza un pedido ni paga. Devuelve la lista tras el cambio, con la misma forma que mercadona_get_shopping_list.",
  },
  input: removeFromShoppingListInput,
  readOnly: false,
  async execute(session, input) {
    // Validated again here: `execute` is also called directly, and both ids end up in the path.
    assertListId(input.listId);
    assertProductId(input.productId);
    const { path, query } = await listsBase(session);
    // The answer is 200 with an empty body, so it is not read as JSON.
    await session.http.request(`${path}${input.listId}/products/${input.productId}/`, { method: "DELETE", query });
    return fetchShoppingList(session, input.listId);
  },
});
