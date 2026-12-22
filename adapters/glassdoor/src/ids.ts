import { PontixError } from "@pontix/core/adapter";

/**
 * The connector's own name and fixed facts, plus the one parser of what a person or a model passes as an offer. The
 * module imports nothing else from the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "glassdoor";

/** The only origin the connector reads. */
export const ORIGIN = "https://www.glassdoor.es";

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: Glassdoor (www.glassdoor.es), as shown to a visitor without an account";

/** How many offers the first page of a search holds. */
export const PAGE_SIZE = 30;

const invalid = (message: string): PontixError => new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });

/** A listing id is a long number (13 digits at the time of writing); the range keeps the check loose but safe to put in a URL. */
const LISTING_ID = /^\d{8,20}$/;

/**
 * `glassdoor.<suffix>` or a subdomain of it, for Glassdoor's own country sites only. The suffixes are listed, not
 * matched loosely: a loose suffix would also accept `www.glassdoor.attacker.com`, someone else's domain.
 */
const GLASSDOOR_HOST =
  /(?:^|\.)glassdoor\.(?:com|es|co\.uk|de|fr|it|nl|be|at|ch|ie|ca|com\.au|co\.nz|co\.in|com\.mx|com\.ar|com\.br|sg|com\.hk)$/i;

/** True for an https address on a Glassdoor host: the only kind of address from the page's data that is passed on. */
export function isGlassdoorUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && GLASSDOOR_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

/** True when `value` can be put in a path or query as a listing id. */
export const isListingId = (value: string): boolean => LISTING_ID.test(value);

/** A listing id, from the digits themselves or from a Glassdoor link that holds it as `jl` or `jobListingId`. Refused before any request otherwise. */
export function parseListingId(value: string): string {
  const candidate = value.trim();
  if (isListingId(candidate)) return candidate;
  let url: URL | undefined;
  try {
    url = new URL(candidate);
  } catch {
    url = undefined;
  }
  if (url !== undefined && url.protocol === "https:" && GLASSDOOR_HOST.test(url.hostname)) {
    const id = url.searchParams.get("jl") ?? url.searchParams.get("jobListingId");
    if (id !== null && isListingId(id)) return id;
  }
  throw invalid(`"${value.slice(0, 60)}" is not a listing id; use the id a search returns, or a Glassdoor link with jl= or jobListingId=.`);
}
