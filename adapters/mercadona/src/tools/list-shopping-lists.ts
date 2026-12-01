import { defineTool, z } from "@pontix/core/adapter";
import { listsBase, toShoppingListIndex } from "../shopping-lists.js";
import type { MercadonaSession } from "../session.js";

export const listShoppingListsInput = z.object({});

export const listShoppingLists = defineTool<MercadonaSession, typeof listShoppingListsInput>({
  name: "list_shopping_lists",
  description:
    "List the signed-in account's saved Mercadona shopping lists (\"Mis listas\"): each list's id, name and number of " +
    "products. Use the id with mercadona_get_shopping_list to see the products. Read-only; lists are never cached.",
  descriptions: {
    es:
      "Lista las listas de la compra guardadas de la cuenta en Mercadona (\"Mis listas\"): identificador, nombre y número " +
      "de productos de cada una. Usa el identificador con mercadona_get_shopping_list para ver los productos. Solo " +
      "lectura; las listas nunca se guardan en caché.",
  },
  input: listShoppingListsInput,
  readOnly: true,
  async execute(session) {
    const { path, query } = await listsBase(session);
    return toShoppingListIndex(await session.http.requestJson<unknown>(path, { query }));
  },
});
