import { defineTool, z } from "@pontix/core/adapter";
import { assertListId, fetchShoppingList, listIdSchema } from "../shopping-lists.js";
import type { MercadonaSession } from "../session.js";

export const getShoppingListInput = z.object({ listId: listIdSchema });

export const getShoppingList = defineTool<MercadonaSession, typeof getShoppingListInput>({
  name: "get_shopping_list",
  description:
    "Get one saved Mercadona shopping list: its id, name and number of products, and for each product its id, name, " +
    "packaging, unit price in euros, price per reference unit (litre, kilo), the quantity the store suggests, and " +
    "whether it is available. Takes the list id from mercadona_list_shopping_lists. Read-only; never cached.",
  descriptions: {
    es:
      "Obtiene una lista de la compra guardada en Mercadona: identificador, nombre y número de productos y, por producto, " +
      "identificador, nombre, formato, precio unitario en euros, precio por unidad de referencia (litro, kilo), la " +
      "cantidad que sugiere la tienda y si está disponible. Recibe el identificador de mercadona_list_shopping_lists. " +
      "Solo lectura; nunca se guarda en caché.",
  },
  input: getShoppingListInput,
  readOnly: true,
  async execute(session, input) {
    assertListId(input.listId);
    return fetchShoppingList(session, input.listId);
  },
});
