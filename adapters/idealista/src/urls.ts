import type { SearchQuery } from "./shapes.js";

/**
 * The site's own search URLs, as its links spell them (confirmed on live pages, 2026-12-12):
 * `/alquiler-viviendas/madrid-madrid/`, with filters as one `con-` segment of comma-joined tokens
 * (`/con-precio-hasta_1500,de-dos-dormitorios/`) and `pagina-N.htm` after it for page 2 and on.
 */
const OPERATION_SEGMENT = { rent: "alquiler-viviendas", sale: "venta-viviendas" } as const;

/** The site's tokens for a bedroom count. It offers 1, 2 and 3 exactly and "4 or more" (`de-cuatro-cinco-habitaciones-o-mas`). */
const BEDROOM_TOKEN: Readonly<Record<number, string>> = {
  1: "de-un-dormitorio",
  2: "de-dos-dormitorios",
  3: "de-tres-dormitorios",
  4: "de-cuatro-cinco-habitaciones-o-mas",
};

const SEGMENT = "[a-z0-9]+(?:-[a-z0-9]+)*";
/** A location slug as the site's URLs spell it: lowercase words joined by hyphens, one or two segments (`madrid-madrid`, `valencia/benimaclet`). */
const LOCATION = new RegExp(`^${SEGMENT}(?:/${SEGMENT})*/?$`);
/** Segments the site uses for its own purposes after the location; a location must not smuggle one in. */
const RESERVED = /^(?:con-|pagina-|mapa|ordenado)/;

/** Whether `location` is a slug the connector will put in a path: no `..`, no leading slash, nothing but lowercase letters, digits, hyphens and slashes. */
export function isLocationSlug(location: string): boolean {
  if (!LOCATION.test(location)) return false;
  return location.split("/").every((segment) => !RESERVED.test(segment));
}

/** The filter tokens of a query, in the order the site's own links put them: price up to, price from, size, bedrooms. */
export function filterTokens(query: SearchQuery): string[] {
  const tokens: string[] = [];
  if (query.maxPrice !== undefined) tokens.push(`precio-hasta_${query.maxPrice}`);
  if (query.minPrice !== undefined) tokens.push(`precio-desde_${query.minPrice}`);
  if (query.minSize !== undefined) tokens.push(`metros-cuadrados-mas-de_${query.minSize}`);
  const bedrooms = query.bedrooms === undefined ? undefined : BEDROOM_TOKEN[query.bedrooms];
  if (bedrooms !== undefined) tokens.push(bedrooms);
  return tokens;
}

/** The path of one page of a search. */
export function searchPath(query: SearchQuery): string {
  const tokens = filterTokens(query);
  const filter = tokens.length === 0 ? "" : `con-${tokens.join(",")}/`;
  const page = query.page > 1 ? `pagina-${query.page}.htm` : "";
  return `/${OPERATION_SEGMENT[query.operation]}/${query.location.replace(/\/$/, "")}/${filter}${page}`;
}

/** The path of one listing's page. */
export const listingPath = (id: string): string => `/inmueble/${id}/`;
