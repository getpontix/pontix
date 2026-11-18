import { describe, expect, it, vi } from "vitest";
import { buildSearchQuery, searchListings, searchListingsInput, toListingSearch } from "./search-listings.js";
import search from "../__fixtures__/search.capture.json" with { type: "json" };
import type { WallapopSession } from "../session.js";

/** The fixture is the captured search body, trimmed to four ads and scrubbed. */
const CENTRE = { latitude: 43.3, longitude: -3.7 };

function parse(input: Record<string, unknown>) {
  return searchListingsInput.parse({ query: "ps5", ...input });
}

function sessionAnswering(payload: unknown) {
  const requestJson = vi.fn(async () => payload);
  const session = { publicHttp: { requestJson } } as unknown as WallapopSession;
  return { session, requestJson };
}

describe("buildSearchQuery", () => {
  it("sends the parameters the capture showed, closest first when there is a centre", () => {
    expect(buildSearchQuery(parse(CENTRE))).toEqual({
      keywords: "ps5",
      latitude: 43.3,
      longitude: -3.7,
      order_by: "closest",
      search_country: "ES",
      search_section: "organic_search_results",
      section_type: "keyword_search",
      source: "search_box",
    });
  });

  it("falls back to relevance, and sends no coordinates, without a centre", () => {
    const query = buildSearchQuery(parse({}));
    expect(query).toMatchObject({ order_by: "most_relevance" });
    expect(query).not.toHaveProperty("latitude");
  });

  it("lets the caller choose relevance even with a centre", () => {
    expect(buildSearchQuery(parse({ ...CENTRE, orderBy: "most_relevance" }))).toMatchObject({
      order_by: "most_relevance",
      latitude: 43.3,
    });
  });

  it("sends price bounds as Wallapop's own parameters, in euros", () => {
    expect(buildSearchQuery(parse({ minPriceEur: 300, maxPriceEur: 500.5 }))).toMatchObject({
      min_sale_price: 300,
      max_sale_price: 500.5,
    });
  });

  it("omits a price bound that was not given", () => {
    const query = buildSearchQuery(parse({ maxPriceEur: 100 }));
    expect(query).toHaveProperty("max_sale_price", 100);
    expect(query).not.toHaveProperty("min_sale_price");
  });

  it("sends a page token alone, since the cursor already carries the query", () => {
    expect(buildSearchQuery(parse({ ...CENTRE, maxPriceEur: 9, pageToken: "CURSOR" }))).toEqual({ next_page: "CURSOR" });
  });

  it.each([
    ["only a latitude", { latitude: 43.3 }],
    ["only a longitude", { longitude: -3.7 }],
    ["closest without a centre", { orderBy: "closest" }],
    ["a minimum above the maximum", { minPriceEur: 50, maxPriceEur: 10 }],
  ])("refuses %s before any request", (_name, input) => {
    expect(() => buildSearchQuery(parse(input))).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });
});

describe("toListingSearch", () => {
  const result = toListingSearch(search, { limit: 20, ...CENTRE });

  it("maps every row into our own shape", () => {
    expect(result.listings[0]).toEqual({
      id: "aaa111bbb222",
      title: "Patines en línea infantiles talla 30-32",
      description: "Patines en línea para niños, extensibles en tres tallas.\n\n- Talla EU 30-32.\n- Peso máximo: 60 Kg.",
      price: 10,
      currency: "EUR",
      city: "Igollo de Camargo",
      region: "Cantabria",
      distanceKm: 23.8,
      reserved: false,
      shippingAllowed: true,
      url: "https://es.wallapop.com/item/patines-infantiles-ejemplo-1000000001",
      createdAt: "2026-04-03T19:34:51.370Z",
      modifiedAt: "2026-09-10T06:23:11.906Z",
    });
  });

  it("carries no seller id, postal code or coordinates in any row", () => {
    for (const row of result.listings) {
      for (const key of ["sellerId", "latitude", "longitude", "postalCode", "userId"]) {
        expect(row).not.toHaveProperty(key);
      }
    }
    expect(result.listings[0]!.distanceKm).toBe(23.8);
  });

  it("redacts contacts before cutting the description, never leaving digits behind", () => {
    const raw = structuredClone(search);
    const filler = "y".repeat(285);
    raw.data.section.items[0]!.title = "Llama al 612345678";
    raw.data.section.items[0]!.description = `${filler} 612 34 56 78 o a@b.es`;
    const row = toListingSearch(raw, { limit: 1, ...CENTRE }).listings[0]!;
    expect(row.title).toBe("Llama al [redacted]");
    expect(row.description).toContain(`${filler} [redacted]`);
    expect(row.description).not.toMatch(/\d{2}|@/);
    expect(row.description!.endsWith("…")).toBe(true);
  });

  it("reports the reserved flag as the ad has it", () => {
    expect(result.listings.map((l) => l.reserved)).toEqual([false, false, false, true]);
  });

  it("says shipping is allowed only when the item can ship and the seller allows it", () => {
    // Real ads: item shippable but seller opted out; synthetic last row: item not shippable.
    expect(result.listings.map((l) => l.shippingAllowed)).toEqual([true, false, true, false]);
  });

  it("keeps a place whose name is not a town", () => {
    expect(result.listings[2]).toMatchObject({ city: "Centro Militar Araka", region: "País Vasco" });
  });

  it("computes a straight-line distance to one decimal, growing with the gap", () => {
    const distances = result.listings.map((l) => l.distanceKm as number);
    expect(distances[0]).toBe(23.8);
    expect(distances[3]).toBeGreaterThan(250);
    expect(distances.every((d) => Number(d.toFixed(1)) === d)).toBe(true);
  });

  it("has no distance without a centre", () => {
    expect(toListingSearch(search, { limit: 20 }).listings.every((l) => l.distanceKm === null)).toBe(true);
  });

  it("counts what it returned and what the limit cut, and offers the cursor", () => {
    expect(result).toMatchObject({
      returned: 4,
      omittedByLimit: 0,
      hasMore: true,
      nextPageToken: "NEXT_PAGE_CURSOR_PLACEHOLDER",
    });
    const cut = toListingSearch(search, { limit: 3 });
    expect(cut).toMatchObject({ returned: 3, omittedByLimit: 1 });
    expect(cut.listings.map((l) => l.id)).toEqual(["aaa111bbb222", "ccc333ddd444", "eee555fff666"]);
  });

  it("reports no next page when the cursor is gone", () => {
    const last = { ...search, meta: {} };
    expect(toListingSearch(last, { limit: 20 })).toMatchObject({ hasMore: false, nextPageToken: null });
  });

  it("cuts a long description and marks the cut", () => {
    const long = structuredClone(search);
    long.data.section.items[0]!.description = "x".repeat(500);
    const text = toListingSearch(long, { limit: 1 }).listings[0]!.description as string;
    expect(text).toHaveLength(301);
    expect(text.endsWith("…")).toBe(true);
  });

  it("reports absent optional fields as null instead of inventing them", () => {
    const bare = { data: { section: { items: [{ id: "a1", title: "t", web_slug: "t-1" }] } }, meta: {} };
    expect(toListingSearch(bare, { limit: 5, ...CENTRE }).listings[0]).toEqual({
      id: "a1",
      title: "t",
      description: null,
      price: null,
      currency: null,
      city: null,
      region: null,
      distanceKm: null,
      reserved: null,
      shippingAllowed: null,
      url: "https://es.wallapop.com/item/t-1",
      createdAt: null,
      modifiedAt: null,
    });
  });

  it("raises upstream-changed when the envelope is gone", () => {
    expect(() => toListingSearch({ results: [] }, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("raises upstream-changed when a row lost its id", () => {
    const drift = { data: { section: { items: [{ title: "t", web_slug: "s" }] } }, meta: {} };
    expect(() => toListingSearch(drift, { limit: 5 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("the tool", () => {
  it("reads the public endpoint with the built query and nothing authenticated", async () => {
    const { session, requestJson } = sessionAnswering(search);
    const out = (await searchListings.execute(session, parse(CENTRE), {} as never)) as { returned: number };

    expect(out.returned).toBe(4);
    expect(requestJson).toHaveBeenCalledOnce();
    expect(requestJson).toHaveBeenCalledWith("/api/v3/search/section", {
      query: expect.objectContaining({ keywords: "ps5", order_by: "closest" }),
    });
  });

  it("round-trips the page token: what comes out is what goes back in", async () => {
    const first = sessionAnswering(search);
    const page1 = (await searchListings.execute(first.session, parse(CENTRE), {} as never)) as { nextPageToken: string };

    const second = sessionAnswering({ data: { section: { items: [] } }, meta: {} });
    const page2 = (await searchListings.execute(
      second.session,
      parse({ ...CENTRE, pageToken: page1.nextPageToken }),
      {} as never,
    )) as { returned: number; hasMore: boolean };

    expect(second.requestJson).toHaveBeenCalledWith("/api/v3/search/section", {
      query: { next_page: "NEXT_PAGE_CURSOR_PLACEHOLDER" },
    });
    expect(page2).toMatchObject({ returned: 0, hasMore: false });
  });

  it("refuses a bad request without sending anything", async () => {
    const { session, requestJson } = sessionAnswering(search);
    await expect(searchListings.execute(session, parse({ latitude: 43.3 }), {} as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it("is read-only and declares that it returns other people's data", () => {
    expect(searchListings.readOnly).toBe(true);
    expect(searchListings.thirdPartyData).toEqual(["ad text written by sellers"]);
  });

  it("keeps limit within one page", () => {
    expect(searchListingsInput.safeParse({ query: "x", limit: 41 }).success).toBe(false);
    expect(searchListingsInput.parse({ query: "x" }).limit).toBe(20);
  });
});
