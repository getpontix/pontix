import { defineTool, z } from "@pontix/core/adapter";
import { createdListId, fetchShoppingList, listsBase } from "../shopping-lists.js";
import type { MercadonaSession } from "../session.js";

export const createShoppingListInput = z.object({
  name: z.string().trim().min(1).max(100).describe("The name of the new list, e.g. `Mensual`."),
});

export const createShoppingList = defineTool<MercadonaSession, typeof createShoppingListInput>({
  name: "create_shopping_list",
  description:
    "WRITES to your Mercadona shopping lists: creates a new, empty list with the given name. Calling it twice creates " +
    "two lists, so check mercadona_list_shopping_lists first. It never places an order or pays, and it does not touch " +
    "the cart. Returns the new list, in the same shape as mercadona_get_shopping_list.",
  descriptions: {
    es:
      "ESCRIBE en tus listas de la compra de Mercadona: crea una lista nueva y vacía con el nombre indicado. Llamarla dos " +
      "veces crea dos listas, así que consulta antes mercadona_list_shopping_lists. Nunca realiza un pedido ni paga, y no " +
      "toca el carrito. Devuelve la lista nueva, con la misma forma que mercadona_get_shopping_list.",
  },
  input: createShoppingListInput,
  readOnly: false,
  async execute(session, input) {
    const { path, query } = await listsBase(session);
    // Not repeated on a failure we cannot read: a second send could make a second list.
    const created = await session.http.requestJson<unknown>(path, {
      method: "POST",
      query,
      body: { name: input.name },
    });
    const id = createdListId(created);
    try {
      return await fetchShoppingList(session, id);
    } catch {
      // The list exists now. Failing here would invite a retry that makes a second one, so
      // answer with what is known: a new list is empty (observed on 2026-12-01).
      return { id, name: input.name, productCount: 0, items: [] };
    }
  },
});
