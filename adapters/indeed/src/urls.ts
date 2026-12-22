import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, OFFER_LOCATION, ORIGIN } from "./ids.js";
import type { PostedWithin, SearchQuery } from "./shapes.js";

/**
 * The site's own pages, as its web app calls them (confirmed on the live service, 2026-12-22). Nothing here sends a
 * request: the functions build the same-origin path a caller fetches.
 */
const invalid = (message: string): PontixError => new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });

/** The `fromage` (days) value of each way to say how recent an offer is. */
export const POSTED_WITHIN_DAYS: Readonly<Record<PostedWithin, number>> = { day: 1, "3days": 3, week: 7, "2weeks": 14 };

/** The longest keyword or place a search takes. */
const MAX_TEXT = 200;

const own = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

function text(name: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_TEXT) throw invalid(`${name} is too long (${trimmed.length} characters; the most is ${MAX_TEXT}).`);
  return trimmed;
}

/** The path (and query) of one search: the first page of results, newest filters applied. Needs a keyword or a place. */
export function searchPath(query: SearchQuery): string {
  const keyword = text("keyword", query.keyword);
  const location = text("location", query.location);
  if (keyword === undefined && location === undefined) throw invalid("A search needs a keyword or a location.");
  if (query.postedWithin !== undefined && !own(POSTED_WITHIN_DAYS, query.postedWithin)) {
    throw invalid(`postedWithin must be one of ${Object.keys(POSTED_WITHIN_DAYS).join(", ")}, got "${String(query.postedWithin)}".`);
  }
  const parts: string[] = [];
  if (keyword !== undefined) parts.push(`q=${encodeURIComponent(keyword)}`);
  if (location !== undefined) parts.push(`l=${encodeURIComponent(location)}`);
  if (query.postedWithin !== undefined) parts.push(`fromage=${POSTED_WITHIN_DAYS[query.postedWithin]}`);
  return `/jobs?${parts.join("&")}`;
}

const JOBKEY = /^[0-9a-f]{16}$/i;

/** The search URL that opens one offer. A bare `/jobs?vjk=` returns no data (verified), and `/viewjob` is refused to anonymous visitors. */
export function offerPath(jobkey: string): string {
  if (!JOBKEY.test(jobkey)) throw invalid(`A job key is 16 hexadecimal characters, got "${jobkey}".`);
  return `/jobs?l=${encodeURIComponent(OFFER_LOCATION)}&vjk=${jobkey}`;
}

const INDEED_HOST = /(?:^|\.)indeed\.com$/i;

/** A job key, from the key itself or from an Indeed link that holds it as `jk` or `vjk`. Lowercase. Refused before any request otherwise. */
export function parseJobkey(value: string): string {
  const candidate = value.trim();
  if (JOBKEY.test(candidate)) return candidate.toLowerCase();
  let url: URL | undefined;
  try {
    url = new URL(candidate);
  } catch {
    url = undefined;
  }
  if (url !== undefined && url.protocol === "https:" && INDEED_HOST.test(url.hostname)) {
    const key = url.searchParams.get("jk") ?? url.searchParams.get("vjk");
    if (key !== null && JOBKEY.test(key)) return key.toLowerCase();
  }
  throw invalid(`"${value.slice(0, 60)}" is not a job key; use the id a search returns, or an Indeed link with jk= or vjk=.`);
}

/** The public page of an offer, for a person to open. The connector never fetches it. */
export function webUrl(jobkey: string): string {
  return `${ORIGIN}/viewjob?jk=${encodeURIComponent(jobkey)}`;
}
