import { describe, expect, it, vi } from "vitest";
import { setFavorite } from "./favorites.js";
import { addFavorite } from "./tools/add-favorite.js";
import { removeFavorite } from "./tools/remove-favorite.js";
import type { WallapopSession } from "./session.js";

function sessionAnswering204() {
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  return { session: { http: { request } } as unknown as WallapopSession, request };
}

describe("setFavorite", () => {
  it("PUTs the flag as JSON to the item's favorite path and reports the new state", async () => {
    const { session, request } = sessionAnswering204();

    await expect(setFavorite(session, "nz08n1971e6o", true)).resolves.toEqual({
      itemId: "nz08n1971e6o",
      favorited: true,
    });
    expect(request).toHaveBeenCalledWith("/api/v3/items/nz08n1971e6o/favorite", {
      method: "PUT",
      body: { favorited: true },
      safeToRepeat: true,
    });
  });

  it.each(["", "abc", "../me", "NZ08N1971E6O", "nz08n1971e6o/x", "nz08n1971e6o?a=1", "a b c d e f g"])(
    "refuses %j before sending anything",
    async (id) => {
      const { session, request } = sessionAnswering204();
      await expect(setFavorite(session, id, true)).rejects.toMatchObject({ code: "invalid_input" });
      expect(request).not.toHaveBeenCalled();
    },
  );
});

describe("add_favorite and remove_favorite", () => {
  it("are writes, so they register only with --allow-writes", () => {
    expect(addFavorite.readOnly).toBe(false);
    expect(removeFavorite.readOnly).toBe(false);
  });

  it("send true to add and false to remove", async () => {
    const { session, request } = sessionAnswering204();
    expect(await addFavorite.execute(session, { itemId: "nz08n1971e6o" }, {} as never)).toEqual({ itemId: "nz08n1971e6o", favorited: true });
    expect(await removeFavorite.execute(session, { itemId: "nz08n1971e6o" }, {} as never)).toEqual({ itemId: "nz08n1971e6o", favorited: false });
    expect(request.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      expect.objectContaining({ body: { favorited: true } }),
      expect.objectContaining({ body: { favorited: false } }),
    ]);
  });
});
