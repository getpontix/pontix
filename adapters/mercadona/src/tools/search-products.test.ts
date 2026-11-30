import { describe, expect, it, vi } from "vitest";
import type { MercadonaSession } from "../session.js";
import { searchProducts, searchProductsInput, toSearchResult } from "./search-products.js";
import searchFixture from "../__fixtures__/search.observed.json" with { type: "json" };

/**
 * The fixture's hit fields were observed in traffic; the envelope keys
 * (`hits`, `nbHits`) are candidates, see `mappers.json`.
 */
describe("toSearchResult", () => {
  it("maps a hit into the compact product, dropping the heavy parts", () => {
    const result = toSearchResult(searchFixture, 10);

    expect(result.total).toBe(3);
    expect(result.products[0]).toEqual({
      id: "10379",
      name: "Leche entera Hacendado",
      packaging: "Brick 1 L",
      unitPrice: 0.89,
      referencePrice: 0.89,
      referenceFormat: "L",
      unitName: "ud.",
      isBulk: false,
      available: true,
      thumbnail: "https://prod-mercadona.imgix.net/images/10379.jpg",
      url: "https://tienda.mercadona.es/product/10379/leche-entera-hacendado",
    });
    expect(JSON.stringify(result)).not.toContain("nutrition");
  });

  it("honours the limit but still reports every match", () => {
    const result = toSearchResult(searchFixture, 2);

    expect(result.products.map((p) => p.id)).toEqual(["10379", "10380"]);
    expect(result.total).toBe(3);
  });

  it("marks a product unavailable when it carries an unavailable_from date", () => {
    expect(toSearchResult(searchFixture, 10).products[2]?.available).toBe(false);
  });

  it("marks an unpublished product unavailable and keeps a bulk flag of false as false", () => {
    const result = toSearchResult({ hits: [{ id: "1", published: false, is_bulk: false }] }, 5);

    expect(result.products[0]).toMatchObject({ available: false, isBulk: false });
  });

  it("falls back to the number of hits when no total is sent", () => {
    expect(toSearchResult({ hits: [{ id: "1" }, { id: "2" }] }, 1).total).toBe(2);
  });

  it("fails loudly, naming keys only, when the list is gone", () => {
    expect(() => toSearchResult({ resultados: [] }, 5)).toThrowError(/Keys received: resultados/);
  });
});

describe("search_products", () => {
  function session(warehouse = "4045") {
    const requestJson = vi.fn(async () => searchFixture);
    const warehouseFn = vi.fn(async () => warehouse);
    return {
      requestJson,
      warehouseFn,
      session: { searchHttp: { requestJson }, warehouse: warehouseFn } as unknown as MercadonaSession,
    };
  }

  it("is read-only", () => {
    expect(searchProducts.readOnly).toBe(true);
  });

  it("posts the query with the account's warehouse, in Spanish", async () => {
    const { session: s, requestJson } = session("4045");

    await searchProducts.execute(s, searchProductsInput.parse({ query: "  leche " }), {} as never);

    expect(requestJson).toHaveBeenCalledWith("/search", {
      method: "POST",
      safeToRepeat: true,
      body: { query: "leche", wh: "4045", lang: "es" },
    });
  });

  it("defaults the limit to 10 and rejects out-of-range input", () => {
    expect(searchProductsInput.parse({ query: "x" }).limit).toBe(10);
    expect(() => searchProductsInput.parse({ query: "   " })).toThrow();
    expect(() => searchProductsInput.parse({ query: "x".repeat(101) })).toThrow();
    expect(() => searchProductsInput.parse({ query: "x", limit: 51 })).toThrow();
  });
});
