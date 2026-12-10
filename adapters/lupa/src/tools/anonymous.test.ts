import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OFFER_ROWS,
  PRODUCT_DETAIL,
  PRODUCT_ROWS,
  PROVINCES,
  STORES_BY_PROVINCE,
  envelope,
  fakeApi,
  testContext,
} from "../__fixtures__/api.js";
import adapter from "../index.js";
import { APPROX_PRICE_NOTE } from "../ids.js";
import type { LupaSession } from "../session.js";
import { findStoresInput, findStoresTool, filterStores, chooseProvinces, toProvinces, toStores } from "./find-stores.js";
import { freshOffersInput, freshOffersTool, toOffers } from "./fresh-offers.js";
import { getProductInput, getProductTool } from "./get-product.js";
import { searchProductsInput, searchProductsTool, toProducts } from "./search-products.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function session(routes: Parameters<typeof fakeApi>[0]): Promise<LupaSession> {
  vi.stubGlobal("fetch", fakeApi(routes).fetchMock);
  return await adapter.createSession(testContext());
}

const run = <T>(tool: { execute: (s: LupaSession, i: never, c: never) => Promise<unknown> }, s: LupaSession, input: unknown) =>
  tool.execute(s, input as never, {} as never) as Promise<T>;

describe("lupa_search_products", () => {
  it("keeps a repeated product once, takes the first image field there is, and carries no price", () => {
    const out = toProducts(PRODUCT_ROWS, 10);
    expect(out.total).toBe(2);
    expect(out.products).toEqual([
      { id: 101, name: "ARROZ LARGO EJEMPLO 1 KG", imageUrl: "https://example.test/p/101.jpg" },
      { id: 102, name: "ARROZ CON LECHE EJEMPLO 250 GRS", imageUrl: "https://example.test/p/102s.jpg" },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/price|pvp/i);
  });

  it("trims to the limit but reports the total, and reads no data as no matches", () => {
    expect(toProducts(PRODUCT_ROWS, 1)).toMatchObject({ total: 2, products: [{ id: 101 }] });
    expect(toProducts(undefined, 5)).toEqual({ total: 0, products: [] });
  });

  it("reports drift for a row without an id, or data that is not a list", () => {
    expect(() => toProducts([{ Name: "X" }], 5)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toProducts({ nope: 1 }, 5)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toProducts(["x"], 5)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("asks the anonymous endpoint with the query", async () => {
    const { fetchMock, seen } = fakeApi({ getProductsByName: () => envelope(PRODUCT_ROWS) });
    vi.stubGlobal("fetch", fetchMock);
    const s = await adapter.createSession(testContext());

    const out = await run<{ total: number }>(searchProductsTool, s, searchProductsInput.parse({ query: " arroz " }));
    expect(out.total).toBe(2);
    expect(seen.at(-1)?.query.get("name")).toBe("arroz");
    expect(seen.at(-1)?.headers).not.toHaveProperty("token");
  });

  it("rejects an empty query and a silly limit", () => {
    expect(() => searchProductsInput.parse({ query: " " })).toThrow();
    expect(() => searchProductsInput.parse({ query: "a", limit: 500 })).toThrow();
  });
});

describe("lupa_get_product", () => {
  it("reads the label fields, dropping blanks, and the producer", async () => {
    const s = await session({ getProductDetail: () => envelope(PRODUCT_DETAIL) });
    const out = await run(getProductTool, s, getProductInput.parse({ id: 101 }));
    expect(out).toEqual({
      id: 101,
      name: "ARROZ LARGO EJEMPLO 1 KG",
      imageUrl: "https://example.test/p/101.jpg",
      nutritionFacts: ["grasas(20GR)", "hidratos(70GR)"],
      ingredients: ["Arroz", "Sal"],
      storage: "Lugar seco",
      provider: { name: "Ejemplo S.A.", address: "C/ Ejemplo 1" },
      alcoholicVol: null,
      distinctive: ["Producto refrigerado"],
      safetyPrecautions: ["Contiene gluten", "Conservar en frio"],
      additionalMessage: null,
    });
  });

  it("copes with a product whose label fields are all null", async () => {
    const bare = { Id: 5, Name: "AGUA", ImageUrl: null, NutritionFacts: null, IngredientList: null, AdditionalInfo: null, Distinctive: null, SafetyPrecautions: null };
    const s = await session({ getProductDetail: () => envelope(bare) });
    expect(await run(getProductTool, s, { id: 5 })).toMatchObject({ nutritionFacts: [], ingredients: [], provider: null, distinctive: [], safetyPrecautions: [] });
  });

  it("says so when the product does not exist", async () => {
    const s = await session({ getProductDetail: () => envelope(null) });
    await expect(run(getProductTool, s, { id: 9 })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("lupa_find_stores", () => {
  const provinces = toProvinces(PROVINCES);

  it("reads the province list, and an error code with no list as none", () => {
    expect(provinces).toEqual([
      { id: "39", name: "Cantabria", region: "Cantabria" },
      { id: "47", name: "Valladolid", region: "Castilla y León" },
    ]);
    expect(toStores({ Header: { resultCode: 1, answer: "Error al obtener las tiendas" }, ListStoresByCity: [] }, "X")).toEqual([]);
    expect(toStores({ Header: { resultCode: 1 } }, "X")).toEqual([]);
    expect(() => toStores({ Header: { resultCode: 0 } }, "X")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("picks the province by name (any case and accents), by number, or by postal code", () => {
    const pick = (input: object) => chooseProvinces(provinces, findStoresInput.parse(input)).map((p) => p.id);
    expect(pick({ province: "CANTABRIA" })).toEqual(["39"]);
    expect(pick({ province: "47" })).toEqual(["47"]);
    expect(pick({ postalCode: "47001" })).toEqual(["47"]);
    expect(pick({ postalCode: "28001" })).toEqual([]);
    expect(pick({ city: "Santander" })).toEqual(["39", "47"]);
    expect(() => pick({ province: "Atlantis" })).toThrowError(/Provinces with stores: Cantabria, Valladolid/);
  });

  it("filters by city (accents and case ignored) and by postal code, and parses coordinates", () => {
    const stores = toStores(STORES_BY_PROVINCE["39"], "Cantabria");
    expect(stores[0]).toMatchObject({ storeId: 95, city: "SANTANDER", postalCode: "39001", province: "Cantabria", latitude: 43.463305, longitude: -3.81164 });
    expect(filterStores(stores, findStoresInput.parse({ city: "santander" })).map((s) => s.storeId)).toEqual([95]);
    expect(filterStores(stores, findStoresInput.parse({ postalCode: "39213" })).map((s) => s.storeId)).toEqual([216]);
  });

  it("asks only the postal code's province, and requires some filter", async () => {
    const { fetchMock, seen } = fakeApi({
      getProvinces: () => envelope(PROVINCES),
      getStoreByProvince: ({ query }) => envelope(STORES_BY_PROVINCE[query.get("idPrvFk") ?? ""]),
    });
    vi.stubGlobal("fetch", fetchMock);
    const s = await adapter.createSession(testContext());

    const out = await run<{ total: number; stores: { storeId: number }[] }>(findStoresTool, s, findStoresInput.parse({ postalCode: "39001" }));
    expect(out.stores.map((x) => x.storeId)).toEqual([95]);
    expect(seen.filter((x) => x.path === "getStoreByProvince").map((x) => x.query.get("idPrvFk"))).toEqual(["39"]);

    await expect(run(findStoresTool, s, {})).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("checks every province for a city on its own", async () => {
    const { fetchMock, seen } = fakeApi({
      getProvinces: () => envelope(PROVINCES),
      getStoreByProvince: ({ query }) => envelope(STORES_BY_PROVINCE[query.get("idPrvFk") ?? ""]),
    });
    vi.stubGlobal("fetch", fetchMock);
    const s = await adapter.createSession(testContext());

    const out = await run<{ stores: { city: string }[] }>(findStoresTool, s, findStoresInput.parse({ city: "Valladolid" }));
    expect(out.stores.map((x) => x.city)).toEqual(["VALLADOLID"]);
    expect(seen.filter((x) => x.path === "getStoreByProvince")).toHaveLength(2);
  });

  it("rejects a malformed postal code", () => {
    expect(() => findStoresInput.parse({ postalCode: "3900" })).toThrow();
  });
});

describe("lupa_fresh_offers", () => {
  it("lists a repeated offer once and keeps the prices as the API rounded them", () => {
    const offers = toOffers(OFFER_ROWS);
    expect(offers).toHaveLength(2);
    expect(offers[0]).toEqual({
      productId: 1,
      name: "FILETE DE TERNERA, KILO",
      imageUrl: "https://example.test/o/1.jpg",
      approxPriceEur: 19,
      validFrom: "2026-12-10",
      validUntil: "2026-12-16",
    });
  });

  it("keeps the same product when its price or validity differs", () => {
    const again = { ...OFFER_ROWS[0], PVP: 18 };
    expect(toOffers([OFFER_ROWS[0], again])).toHaveLength(2);
  });

  it("labels the price as approximate in the result and in the tool description, in both languages", async () => {
    const s = await session({ getFreshProductsOffers: () => envelope(OFFER_ROWS) });
    const out = await run<{ priceNote: string; total: number; storeId: number }>(freshOffersTool, s, freshOffersInput.parse({ storeId: 95 }));
    expect(out).toMatchObject({ storeId: 95, total: 2, priceNote: APPROX_PRICE_NOTE });
    expect(out.priceNote).toMatch(/round/i);
    expect(freshOffersTool.description).toMatch(/APPROXIMATE, rounded to the whole euro/);
    expect(freshOffersTool.descriptions?.["es"]).toMatch(/APROXIMADOS/);
  });

  it("reports drift for an offer with no product id", () => {
    expect(() => toOffers([{ Name: "X", PVP: 1 }])).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("the anonymous tools", () => {
  it.each([searchProductsTool, getProductTool, findStoresTool, freshOffersTool])("$name is read-only, needs no opt-in and has Spanish text", (tool) => {
    expect(tool.readOnly).toBe(true);
    expect(tool.thirdPartyData).toBeUndefined();
    expect(tool.descriptions?.["es"]).toBeTruthy();
  });
});
