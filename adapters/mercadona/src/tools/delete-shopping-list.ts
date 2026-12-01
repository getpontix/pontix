import { defineTool, z } from "@pontix/core/adapter";
import { assertListId, listIdSchema, listsBase } from "../shopping-lists.js";
import type { MercadonaSession } from "../session.js";

export const deleteShoppingListInput = z.object({ listId: listIdSchema });

export const deleteShoppingList = defineTool<MercadonaSession, typeof deleteShoppingListInput>({
  name: "delete_shopping_list",
  description:
    "WRITES to your Mercadona shopping lists, and cannot be undone: deletes a saved list together with the products in " +
    "it. Takes the list id (from mercadona_list_shopping_lists). It does not touch the cart and never places an order " +
    "or pays. Returns { deleted: true, listId } once Mercadona has accepted it.",
  descriptions: {
    es:
      "ESCRIBE en tus listas de la compra de Mercadona y no se puede deshacer: borra una lista guardada junto con sus " +
      "productos. Recibe el identificador de la lista (el de mercadona_list_shopping_lists). No toca el carrito y nunca " +
      "realiza un pedido ni paga. Devuelve { deleted: true, listId } cuando Mercadona lo ha aceptado.",
  },
  input: deleteShoppingListInput,
  readOnly: false,
  async execute(session, input) {
    // Validated again here: `execute` is also called directly, and the id ends up in the path.
    assertListId(input.listId);
    const { path, query } = await listsBase(session);
    // The answer is 200 with an empty body, so it is not read as JSON.
    await session.http.request(`${path}${input.listId}/`, { method: "DELETE", query });
    return { deleted: true, listId: input.listId };
  },
});
