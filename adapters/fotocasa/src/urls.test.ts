import { describe, expect, it } from "vitest";
import { hasNextPage, isPlaceSegment, listingPath, searchPath } from "./urls.js";

const base = { operation: "rent", location: "madrid-capital", zone: "todas-las-zonas", page: 1 } as const;

describe("searchPath", () => {
  it("spells a rental search as the site's links do, with no query string when there are no filters", () => {
    expect(searchPath(base)).toBe("/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l");
  });

  it("spells a sale search under comprar", () => {
    expect(searchPath({ ...base, operation: "sale", location: "valencia-capital" })).toBe("/es/comprar/viviendas/valencia-capital/todas-las-zonas/l");
  });

  it("puts the zone where the site does, and the page after /l from page 2 on", () => {
    expect(searchPath({ ...base, zone: "chamberi", page: 3 })).toBe("/es/alquiler/viviendas/madrid-capital/chamberi/l/3");
  });

  it("writes every filter under the name the site uses, in a fixed order", () => {
    expect(searchPath({ ...base, minRooms: 2, minSize: 60, maxPrice: 1500, minPrice: 900 })).toBe(
      "/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l?minPrice=900&maxPrice=1500&minSurface=60&minRooms=2",
    );
  });

  it("keeps the filters on a later page", () => {
    expect(searchPath({ ...base, page: 2, maxPrice: 1200 })).toBe("/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l/2?maxPrice=1200");
  });
});

describe("listingPath", () => {
  it("builds a detail path under the operation, with a decorative place and slug", () => {
    expect(listingPath("rent", "190570056")).toBe("/es/alquiler/vivienda/espana/anuncio/190570056/d");
    expect(listingPath("sale", "190394890")).toBe("/es/comprar/vivienda/espana/anuncio/190394890/d");
  });
});

describe("isPlaceSegment", () => {
  it("accepts a slug as the site spells it", () => {
    for (const slug of ["madrid-capital", "chamberi", "todas-las-zonas", "l-eixample", "valencia-capital", "zona-2"]) expect(isPlaceSegment(slug), slug).toBe(true);
  });

  it("refuses anything that could leave the path, add a query or a segment", () => {
    for (const slug of ["", "../etc", "madrid/centro", "/madrid", "Madrid", "madrid capital", "madrid?x=1", "madrid#x", "madrid-", "-madrid", "madrid--capital", "mádrid"]) {
      expect(isPlaceSegment(slug), slug).toBe(false);
    }
  });
});

describe("hasNextPage", () => {
  it("is true while the pages so far hold fewer than the total", () => {
    expect(hasNextPage(1, 170)).toBe(true);
    expect(hasNextPage(5, 170)).toBe(true);
    expect(hasNextPage(6, 170)).toBe(false);
    expect(hasNextPage(1, 30)).toBe(false);
    expect(hasNextPage(1, 0)).toBe(false);
    // The tool never asks past its last page, so that page has no next one however many matches remain.
    expect(hasNextPage(59, 5000)).toBe(true);
    expect(hasNextPage(60, 5000)).toBe(false);
  });
});
