import { describe, expect, it } from "vitest";
import type { SearchQuery } from "./shapes.js";
import { filterTokens, isLocationSlug, listingPath, searchPath } from "./urls.js";

const base: SearchQuery = { operation: "rent", location: "madrid-madrid", page: 1 };

describe("searchPath", () => {
  it("builds the plain search of a place for rent and for sale", () => {
    expect(searchPath(base)).toBe("/alquiler-viviendas/madrid-madrid/");
    expect(searchPath({ ...base, operation: "sale", location: "valencia-valencia" })).toBe("/venta-viviendas/valencia-valencia/");
  });

  it("puts a price ceiling in the one filter segment, as the site's own links do", () => {
    expect(searchPath({ ...base, maxPrice: 1500 })).toBe("/alquiler-viviendas/madrid-madrid/con-precio-hasta_1500/");
  });

  it("adds the page after the filters, from page 2 on", () => {
    expect(searchPath({ ...base, maxPrice: 1500, page: 2 })).toBe("/alquiler-viviendas/madrid-madrid/con-precio-hasta_1500/pagina-2.htm");
    expect(searchPath({ ...base, page: 3 })).toBe("/alquiler-viviendas/madrid-madrid/pagina-3.htm");
    expect(searchPath({ ...base, page: 1 })).not.toContain("pagina-");
  });

  it("joins every filter with commas after one `con-`, in the site's order", () => {
    const path = searchPath({ ...base, bedrooms: 2, minSize: 60, minPrice: 900, maxPrice: 1500 });
    expect(path).toBe("/alquiler-viviendas/madrid-madrid/con-precio-hasta_1500,precio-desde_900,metros-cuadrados-mas-de_60,de-dos-dormitorios/");
  });

  it("names the bedroom groups the site offers, four standing for four or more", () => {
    expect(filterTokens({ ...base, bedrooms: 1 })).toEqual(["de-un-dormitorio"]);
    expect(filterTokens({ ...base, bedrooms: 2 })).toEqual(["de-dos-dormitorios"]);
    expect(filterTokens({ ...base, bedrooms: 3 })).toEqual(["de-tres-dormitorios"]);
    expect(filterTokens({ ...base, bedrooms: 4 })).toEqual(["de-cuatro-cinco-habitaciones-o-mas"]);
    expect(filterTokens({ ...base, minSize: 80 })).toEqual(["metros-cuadrados-mas-de_80"]);
    expect(filterTokens(base)).toEqual([]);
  });

  it("keeps a district path and drops a trailing slash", () => {
    expect(searchPath({ ...base, operation: "sale", location: "valencia/benimaclet" })).toBe("/venta-viviendas/valencia/benimaclet/");
    expect(searchPath({ ...base, location: "valencia/benimaclet/" })).toBe("/alquiler-viviendas/valencia/benimaclet/");
  });
});

describe("isLocationSlug", () => {
  it.each(["madrid-madrid", "barcelona-barcelona", "valencia/benimaclet", "valencia/benimaclet/", "el-perellonet-valencia", "madrid-2"])("accepts %s", (slug) => {
    expect(isLocationSlug(slug)).toBe(true);
  });

  it.each(["", "/madrid-madrid", "../madrid", "madrid/../x", "madrid//centro", "Madrid", "madrid madrid", "madrid_madrid", "madrid?x=1", "madrid#a", "madrid-madrid/con-garaje", "madrid/pagina-2.htm", "madrid.htm", "-madrid", "madrid-", "https://www.idealista.com/", "madrid\\centro"])(
    "rejects %j",
    (slug) => {
      expect(isLocationSlug(slug)).toBe(false);
    },
  );
});

describe("listingPath", () => {
  it("is the site's listing path", () => {
    expect(listingPath("113294207")).toBe("/inmueble/113294207/");
  });
});
