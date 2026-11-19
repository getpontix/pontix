import { describe, expect, it, vi } from "vitest";
import { listFavorites, toFavoriteList } from "./list-favorites.js";
import favorited from "../__fixtures__/favorited.capture.json" with { type: "json" };
import type { WallapopSession } from "../session.js";

describe("toFavoriteList", () => {
  it("maps each favourite into our own shape", () => {
    expect(toFavoriteList(favorited)).toEqual({
      returned: 2,
      favorites: [
        {
          id: "fav111aaa222",
          title: "Consola de ejemplo con juegos",
          price: 700,
          currency: "EUR",
          sellerId: "usr111ccc222",
          sellerName: "Vendedor E.",
          imageUrl: "https://cdn.example/fav111aaa222-1.jpg?w=640",
          shippingAllowed: true,
          url: "https://es.wallapop.com/item/anuncio-ejemplo-favorito-1-1000000001",
        },
        expect.objectContaining({ id: "fav333bbb444", shippingAllowed: false }),
      ],
    });
  });

  it("carries no description, category or seller avatar", () => {
    const [first] = toFavoriteList(favorited).favorites;
    for (const key of ["description", "category_id", "user", "image"]) expect(first).not.toHaveProperty(key);
  });

  it("reports a missing photo as null, and an empty list as empty", () => {
    const [row] = favorited.data;
    const { images: _drop, ...bare } = row as Record<string, unknown>;
    expect(toFavoriteList({ data: [bare] }).favorites[0]?.imageUrl).toBeNull();
    expect(toFavoriteList({ data: [] })).toEqual({ returned: 0, favorites: [] });
  });

  it("fails loudly when a row lost its id", () => {
    expect(() => toFavoriteList({ data: [{ title: "x", slug: "y" }] })).toThrowError(/upstream|shape/i);
  });
});

describe("list_favorites", () => {
  it("reads the signed-in endpoint, newest first, and is read-only third-party data", async () => {
    const requestJson = vi.fn(async () => favorited);
    const session = { http: { requestJson } } as unknown as WallapopSession;

    const out = await listFavorites.execute(session, {}, {} as never);

    expect(requestJson).toHaveBeenCalledWith("/api/v3/user/items/favorited", {
      query: { query: "", order_by: "newest" },
    });
    expect(out).toMatchObject({ returned: 2 });
    expect(listFavorites.readOnly).toBe(true);
    expect(listFavorites.thirdPartyData).toEqual(["ad text written by sellers"]);
  });
});
