import { PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import type { FavoriteChange } from "./shapes.js";
import type { WallapopSession } from "./session.js";

/** Wallapop ids are lowercase letters and digits (`nz08n1971e6o`). Strict: the id becomes a path segment. */
const ITEM_ID = /^[a-z0-9]{6,24}$/;

export const favoriteChangeInput = z.object({
  itemId: z
    .string()
    .regex(ITEM_ID, "Lowercase letters and digits only")
    .describe("The listing's `id`, from wallapop_search_listings or wallapop_list_favorites"),
});

/**
 * Sets the favourite flag of one ad. Shared by the add and the remove tool, which
 * differ only in the flag. Wallapop answers 204 with no body, so the outcome is
 * built from what was asked, after the call succeeded.
 *
 * Setting a state is repeatable without harm, so a send whose answer was lost
 * may be sent again (`safeToRepeat`).
 */
export async function setFavorite(
  session: WallapopSession,
  itemId: string,
  favorited: boolean,
): Promise<FavoriteChange> {
  if (!ITEM_ID.test(itemId)) {
    throw new PontixError("invalid_input", "itemId must be a listing id: lowercase letters and digits only.", {
      adapterId: ADAPTER_ID,
    });
  }
  await session.http.request(`/api/v3/items/${encodeURIComponent(itemId)}/favorite`, {
    method: "PUT",
    body: { favorited },
    safeToRepeat: true,
  });
  return { itemId, favorited };
}
