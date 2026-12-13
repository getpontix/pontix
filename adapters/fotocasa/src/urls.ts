import { PAGE_SIZE } from "./ids.js";
import type { SearchQuery } from "./shapes.js";

/**
 * The site's own search URLs, as its links spell them (confirmed on live pages, 2026-12-13):
 * `/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l`, `/l/2` for page 2 and on, and the filters as a
 * query string (`?minPrice=900&maxPrice=1500&minSurface=60&minRooms=2`). robots.txt allows `/es/` and keeps
 * `/buscar/` off limits, so only these paths are ever requested.
 */
const OPERATION_SEGMENT = { rent: "alquiler", sale: "comprar" } as const;

/** What the whole of a place is called where the zone goes. */
export const ALL_ZONES = "todas-las-zonas";

const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether `segment` is one path segment as the site spells a place: lowercase words joined by hyphens. Nothing that could climb out of the path or add a query. */
export function isPlaceSegment(segment: string): boolean {
  return SEGMENT.test(segment);
}

/** The filters of a query as the site's query string spells them, in a fixed order. */
export function filterParams(query: SearchQuery): [string, string][] {
  const params: [string, string][] = [];
  if (query.minPrice !== undefined) params.push(["minPrice", String(query.minPrice)]);
  if (query.maxPrice !== undefined) params.push(["maxPrice", String(query.maxPrice)]);
  if (query.minSize !== undefined) params.push(["minSurface", String(query.minSize)]);
  if (query.minRooms !== undefined) params.push(["minRooms", String(query.minRooms)]);
  return params;
}

/** The path and query of one page of a search. */
export function searchPath(query: SearchQuery): string {
  const page = query.page > 1 ? `/${query.page}` : "";
  const path = `/es/${OPERATION_SEGMENT[query.operation]}/viviendas/${query.location}/${query.zone}/l${page}`;
  const params = filterParams(query);
  if (params.length === 0) return path;
  return `${path}?${params.map(([key, value]) => `${key}=${value}`).join("&")}`;
}

/**
 * The path of one listing's page. The slug and the place in it are decorative (the site redirects to the real ones),
 * but the operation is not: an id under the wrong one lands on a search page instead (`?propertyNotFound`).
 */
export function listingPath(operation: SearchQuery["operation"], id: string): string {
  return `/es/${OPERATION_SEGMENT[operation]}/vivienda/espana/anuncio/${id}/d`;
}

/** The deepest page the search tool will ask for. */
export const MAX_PAGE = 60;

/** Whether a page number is one that can hold a result for `total` matches; one past the last is an honest empty page. */
export function hasNextPage(page: number, total: number): boolean {
  // The tool asks for at most MAX_PAGE pages, so the last of them has no next page it could ask for.
  return page < MAX_PAGE && page * PAGE_SIZE < total;
}
