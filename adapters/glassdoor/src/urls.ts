import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, isGlassdoorUrl, isListingId, ORIGIN } from "./ids.js";
import type { PostedWithin, SearchQuery } from "./shapes.js";

/**
 * The site's own pages, as its web app calls them (confirmed on the live service, 2026-12-22). Nothing here sends a
 * request: the functions build the same-origin path a caller fetches.
 */
const invalid = (message: string): PontixError => new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });

/** The `fromAge` (days) value of each way to say how recent an offer is. */
export const POSTED_WITHIN_DAYS: Readonly<Record<PostedWithin, number>> = { day: 1, "3days": 3, week: 7, "2weeks": 14 };

/** The longest keyword or place a search takes. */
const MAX_TEXT = 200;

/** The longest term the city autocomplete takes. */
const MAX_TERM = 100;

/**
 * The keyword of a search when the caller only wants to open one listing. The site reads the keyword from the path
 * and then selects the listing `jl` names, whatever the search holds (a cooking search opened a developer's listing),
 * so any word works. A common word keeps the page small; the listing, not the word, decides what comes back.
 */
const OFFER_KEYWORD = "empleo";

const own = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

/**
 * The path form of a keyword or a place: lowercase, words joined by `-`, accents kept (the caller percent-encodes
 * them). Anything that is not a letter or a digit is a word break, which also removes every character that would end a
 * path segment or start a query, a fragment or an offset (`/ ? # % _ .`). `c++` becomes `c`: the symbols carry no
 * meaning in the slug, and the site reads the words back from it.
 */
export function slugify(value: string): string {
  return value
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function slugOf(name: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_TEXT) throw invalid(`${name} is too long (${trimmed.length} characters; the most is ${MAX_TEXT}).`);
  const slug = slugify(trimmed);
  if (slug === "") throw invalid(`${name} needs at least one letter or digit.`);
  return slug;
}

/** The path of the city autocomplete: a JSON array of cities that match the term. */
export function locationLookupPath(term: string): string {
  const trimmed = term.trim();
  if (trimmed === "") throw invalid("A location term cannot be empty.");
  if (trimmed.length > MAX_TERM) throw invalid(`A location term is too long (${trimmed.length} characters; the most is ${MAX_TERM}).`);
  return `/autocomplete/location?locationTypeFilters=CITY&caller=jobs&term=${encodeURIComponent(trimmed)}`;
}

/**
 * The path (and query) of one search: the first page of results. The site reads the words and the city from the
 * path itself, by offsets into the slug (`KO` for the keyword, `IL` for the location), counted on the unencoded
 * text: `/Empleo/<city>-<keyword>-empleos-SRCH_IL.0,<L>_IC<cityId>_KO<L+1>,<L+1+K>.htm`. A search by city alone drops
 * the keyword part, as the site's own links do; a search by keyword alone drops the city.
 */
export function searchPath(query: SearchQuery): string {
  const keyword = slugOf("keyword", query.keyword);
  const city = query.city;
  if (keyword === undefined && city === undefined) throw invalid("A search needs a keyword or a city.");
  if (query.postedWithin !== undefined && !own(POSTED_WITHIN_DAYS, query.postedWithin)) {
    throw invalid(`postedWithin must be one of ${Object.keys(POSTED_WITHIN_DAYS).join(", ")}, got "${String(query.postedWithin)}".`);
  }
  if (query.jobId !== undefined && !isListingId(query.jobId)) throw invalid(`A listing id is 8 to 20 digits, got "${query.jobId.slice(0, 30)}".`);

  let slug: string;
  let offsets: string;
  if (city !== undefined) {
    if (!Number.isSafeInteger(city.id) || city.id <= 0) throw invalid(`A city id is a positive integer, got ${String(city.id)}.`);
    const place = slugOf("city", city.name);
    if (place === undefined) throw invalid("A city needs a name.");
    offsets = `IL.0,${place.length}_IC${city.id}`;
    slug = place;
    if (keyword !== undefined) {
      slug = `${place}-${keyword}`;
      offsets += `_KO${place.length + 1},${place.length + 1 + keyword.length}`;
    }
  } else {
    slug = keyword as string;
    offsets = `KO0,${slug.length}`;
  }

  const params: string[] = [];
  if (query.postedWithin !== undefined) params.push(`fromAge=${POSTED_WITHIN_DAYS[query.postedWithin]}`);
  if (query.jobId !== undefined) params.push(`jl=${query.jobId}`);
  const queryString = params.length > 0 ? `?${params.join("&")}` : "";
  return `/Empleo/${encodeURIComponent(slug)}-empleos-SRCH_${offsets}.htm${queryString}`;
}

/** The search that carries one listing's detail: any search does, so this one is the cheapest neutral keyword plus `jl`. The `/job-listing/` page is refused to a visitor (a security check), so it is never used. */
export function offerPath(listingId: string): string {
  if (!isListingId(listingId)) throw invalid(`A listing id is 8 to 20 digits, got "${listingId.slice(0, 30)}".`);
  return searchPath({ keyword: OFFER_KEYWORD, jobId: listingId });
}

/**
 * A public link to a listing, for a person to open; the connector never fetches it. When the page's own data holds
 * the listing's address that one is better (it names the job); this one is the form that needs only the id.
 */
export function webUrl(listingId: string): string {
  return `${ORIGIN}/job-listing/x-JV.htm?jl=${encodeURIComponent(listingId)}`;
}

/** The listing's own address when the page's data gives one on a Glassdoor host (it names the job), and `webUrl` otherwise. Data is never trusted to point somewhere else. */
export function listingUrl(address: unknown, listingId: string): string {
  return typeof address === "string" && isGlassdoorUrl(address) ? address : webUrl(listingId);
}
