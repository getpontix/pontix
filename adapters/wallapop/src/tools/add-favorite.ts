import { defineTool } from "@pontix/core/adapter";
import type { WallapopSession } from "../session.js";
import { favoriteChangeInput, setFavorite } from "../favorites.js";

export const addFavorite = defineTool<WallapopSession, typeof favoriteChangeInput>({
  name: "add_favorite",
  description:
    "WRITES to your Wallapop account: saves one listing to your favourites. " +
    "Takes the listing's id (from wallapop_search_listings). Saving a listing already saved changes nothing. " +
    "Returns { itemId, favorited: true }.",
  descriptions: {
    es:
      "ESCRIBE en tu cuenta de Wallapop: guarda un anuncio en tus favoritos. " +
      "Recibe el id del anuncio (el de wallapop_search_listings). Guardar uno ya guardado no cambia nada. " +
      "Devuelve { itemId, favorited: true }.",
  },
  input: favoriteChangeInput,
  readOnly: false,
  async execute(session, input) {
    return setFavorite(session, input.itemId, true);
  },
});
