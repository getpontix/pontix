import { describe, expect, it, vi } from "vitest";
import { DETAIL_HTML, RENT_PAGE_HTML } from "../__fixtures__/idealista.js";
import { parseListingDetail, parseListingPage } from "../parse.js";
import type { IdealistaSession } from "../session.js";
import { getListingInput, getListingTool } from "./get-listing.js";
import { checkQuery, searchListingsInput, searchListingsTool } from "./search-listings.js";

const ctx = {} as never;
const base = { operation: "rent", location: "madrid-madrid" } as const;

describe("idealista_search_listings", () => {
  it("passes the query to the session without the filters that were not given, and returns the page with the source line", async () => {
    const search = vi.fn(async () => parseListingPage(RENT_PAGE_HTML, 1));
    const out = (await searchListingsTool.execute({ search } as unknown as IdealistaSession, searchListingsInput.parse({ ...base, maxPrice: 1500, bedrooms: 1 }), ctx)) as {
      total: number;
      page: number;
      count: number;
      hasNextPage: boolean;
      attribution: string;
      listings: { id: string }[];
    };

    expect(search).toHaveBeenCalledWith({ operation: "rent", location: "madrid-madrid", page: 1, maxPrice: 1500, bedrooms: 1 });
    expect(out.total).toBe(2455);
    expect(out.count).toBe(out.listings.length);
    expect(out.hasNextPage).toBe(true);
    expect(out.attribution).toBe("Data: idealista (idealista.com), as shown to a visitor without an account");
  });

  it("reports the cheapest listing of the page", async () => {
    const page = parseListingPage(RENT_PAGE_HTML, 1);
    const out = (await searchListingsTool.execute({ search: async () => page } as unknown as IdealistaSession, searchListingsInput.parse(base), ctx)) as {
      cheapest: { id: string; priceEur: number } | null;
    };
    expect(out.cheapest?.priceEur).toBe(Math.min(...page.listings.map((listing) => listing.priceEur)));
  });

  it("has no cheapest listing on an empty page", async () => {
    const empty = { total: 0, page: 1, hasNextPage: false, listings: [], skipped: 0 };
    const out = (await searchListingsTool.execute({ search: async () => empty } as unknown as IdealistaSession, searchListingsInput.parse(base), ctx)) as { cheapest: unknown; count: number };
    expect(out).toMatchObject({ cheapest: null, count: 0 });
  });

  it("defaults to page 1 and bounds every number", () => {
    expect(searchListingsInput.parse(base).page).toBe(1);
    expect(searchListingsInput.parse({ ...base, page: 60 }).page).toBe(60);
    for (const bad of [{ page: 0 }, { page: 61 }, { bedrooms: 0 }, { bedrooms: 5 }, { minPrice: 0 }, { maxPrice: 1.5 }, { minSize: -1 }, { operation: "lease" }]) {
      expect(() => searchListingsInput.parse({ ...base, ...bad }), JSON.stringify(bad)).toThrow();
    }
  });

  it("rejects a location that is not a slug, and a price range that cannot match, before any request", async () => {
    const search = vi.fn();
    for (const location of ["../etc", "/madrid-madrid", "Madrid Centro", "madrid-madrid/con-garaje"]) {
      await expect(searchListingsTool.execute({ search } as unknown as IdealistaSession, searchListingsInput.parse({ ...base, location }), ctx), location).rejects.toMatchObject({ code: "invalid_input" });
    }
    await expect(searchListingsTool.execute({ search } as unknown as IdealistaSession, searchListingsInput.parse({ ...base, minPrice: 2000, maxPrice: 1000 }), ctx)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(search).not.toHaveBeenCalled();
    expect(() => checkQuery({ location: "valencia/benimaclet", minPrice: 1000, maxPrice: 1000 })).not.toThrow();
  });

  it("explains in its description how to form the slug and that it needs no account", () => {
    expect(searchListingsTool.description).toContain("madrid-madrid");
    expect(searchListingsTool.description).toContain("slug");
    expect(searchListingsTool.description).toContain("no place search");
    expect(searchListingsTool.description).toContain("Needs no account");
  });
});

describe("idealista_get_listing", () => {
  it("passes the id to the session and returns the detail with the source line", async () => {
    const listing = vi.fn(async (id: string) => parseListingDetail(DETAIL_HTML, id));
    const out = (await getListingTool.execute({ listing } as unknown as IdealistaSession, getListingInput.parse({ id: " 113294207 " }), ctx)) as { id: string; priceEur: number; attribution: string };
    expect(listing).toHaveBeenCalledWith("113294207");
    expect(out).toMatchObject({ id: "113294207", priceEur: 1200 });
    expect(out.attribution).toContain("idealista");
  });

  it("accepts digits only as an id", () => {
    expect(getListingInput.parse({ id: "113294207" }).id).toBe("113294207");
    for (const id of ["", "abc", "12a", "../1", "1/2", "1 2", "1".repeat(13)]) expect(() => getListingInput.parse({ id }), id).toThrow();
  });
});
