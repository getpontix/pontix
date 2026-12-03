import { defineTool } from "@pontix/core/adapter";
import type { WallapopSession } from "../session.js";
import { favoriteChangeInput, setFavorite } from "../favorites.js";

export const removeFavorite = defineTool<WallapopSession, typeof favoriteChangeInput>({
  name: "remove_favorite",
  description:
    "WRITES to your Wallapop account: removes one listing from your favourites. " +
    "Takes the listing's id (from wallapop_list_favorites). Removing one that is not saved changes nothing. " +
    "Returns { itemId, favorited: false }.",
  descriptions: {
    es:
      "Escribe en tu cuenta de Wallapop: quita un anuncio de tus favoritos. " +
      "Recibe el id del anuncio (el de wallapop_list_favorites). Quitar uno que no está guardado no cambia nada. " +
      "Devuelve { itemId, favorited: false }.",
  },
  input: favoriteChangeInput,
  readOnly: false,
  async execute(session, input) {
    return setFavorite(session, input.itemId, false);
  },
});
