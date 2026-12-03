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

export const addToShoppingListInput = z.object({ listId: listIdSchema, productId: productIdSchema });

export const addToShoppingList = defineTool<MercadonaSession, typeof addToShoppingListInput>({
  name: "add_to_shopping_list",
  description:
    "WRITES to your Mercadona shopping lists: adds one product to a saved list. Takes the list id (from " +
    "mercadona_list_shopping_lists) and the product id (from mercadona_search_products). It does not touch the cart and " +
    "never places an order or pays. Returns the list after the change, in the same shape as mercadona_get_shopping_list.",
  descriptions: {
    es:
      "Escribe en tus listas de la compra de Mercadona: añade un producto a una lista guardada. Recibe el identificador de " +
      "la lista (el de mercadona_list_shopping_lists) y el del producto (el de mercadona_search_products). No toca el " +
      "carrito y nunca realiza un pedido ni paga. Devuelve la lista tras el cambio, con la misma forma que mercadona_get_shopping_list.",
  },
  input: addToShoppingListInput,
  readOnly: false,
  async execute(session, input) {
    // Validated again here: `execute` is also called directly, and both ids end up in a request.
    assertListId(input.listId);
    assertProductId(input.productId);
    const { path, query } = await listsBase(session);
    // The answer is 201 with an empty body, so it is not read as JSON.
    await session.http.request(`${path}${input.listId}/products/`, {
      method: "POST",
      query,
      body: { merca_code: input.productId },
    });
    return fetchShoppingList(session, input.listId);
  },
});
