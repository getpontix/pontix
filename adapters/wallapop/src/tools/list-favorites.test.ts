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

  it.each([
    ["an object", { data: { id: "x" } }],
    ["null", { data: null }],
    ["a string", { data: "oops" }],
    ["a missing key", {}],
    ["a bare array", [{ id: "x" }]],
  ])("fails with upstream_changed when `data` is %s", (_label, payload) => {
    expect(() => toFavoriteList(payload)).toThrowError(
      expect.objectContaining({ code: "upstream_changed", adapterId: "wallapop" }),
    );
  });

  it("keeps each row's own photo, shipping and url when the rows differ", () => {
    const [a, b] = favorited.data as Record<string, unknown>[];
    const { images: _drop, ...noPhoto } = a as Record<string, unknown>;
    const { favorites } = toFavoriteList({ data: [noPhoto, b] });

    // The first row lost its photo; the second must keep its own, not inherit by position.
    expect(favorites[0]).toMatchObject({ id: "fav111aaa222", imageUrl: null, shippingAllowed: true });
    expect(favorites[1]).toMatchObject({
      id: "fav333bbb444",
      imageUrl: expect.stringContaining("fav333bbb444"),
      shippingAllowed: false,
      url: expect.stringContaining("anuncio-ejemplo-favorito-2"),
    });
  });

  it("keeps the order Wallapop sent", () => {
    const rows = [...favorited.data].reverse();
    expect(toFavoriteList({ data: rows }).favorites.map((f) => f.id)).toEqual(["fav333bbb444", "fav111aaa222"]);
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

describe("list_favorites pagination", () => {
  it("has no next-page signal to expose: the captured meta carries only a search flag", () => {
    expect(favorited.meta).toEqual({ search_enabled: true });
    expect(toFavoriteList(favorited)).not.toHaveProperty("hasMore");
  });

  it("tells the model, in both languages, that only the first page is returned", () => {
    expect(listFavorites.description).toMatch(/only the first page/i);
    expect(listFavorites.descriptions?.es).toMatch(/solo devuelve la primera página/i);
  });
});
