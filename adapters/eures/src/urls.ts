import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, API_BASE, DEFAULT_LANG, MAX_PAGE, PAGE_SIZE, SITE } from "./ids.js";
import type { Experience, PostedWithin, Schedule, SearchQuery, SearchRequest } from "./shapes.js";

/**
 * The portal's own API, as its web app calls it (confirmed on the live service, 2026-12-22): a JSON `POST` to
 * `/jv-search/search` and a `GET` of `/jv/id/<id>?lang=<lang>`. Nothing here sends a request: the functions build
 * what a caller sends.
 */
const invalid = (message: string): PontixError => new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });

/** The `positionScheduleCodes` the search accepts. */
export const SCHEDULE_CODES: Readonly<Record<Schedule, string>> = { fulltime: "fulltime", parttime: "parttime", flextime: "flextime" };

/** The `requiredExperienceCodes` the search accepts. */
export const EXPERIENCE_CODES: Readonly<Record<Experience, string>> = {
  none_required: "none_required",
  up_to_1_year: "up_to_1_year",
  between_1_and_2_years: "between_1_and_2_years",
  between_2_and_5_years: "between_2_and_5_years",
  more_than_5_years: "more_than_5_years",
};

/** The `publicationPeriod` values the search accepts (any other, such as `TODAY`, is a server error). */
export const POSTED_WITHIN_CODES: Readonly<Record<PostedWithin, string>> = { day: "LAST_DAY", "3days": "LAST_THREE_DAYS", week: "LAST_WEEK", month: "LAST_MONTH" };

const own = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

/** A two-letter country code, lowercased, as the search's `locationCodes` spell it. */
export function parseCountry(value: string): string {
  if (!/^[A-Za-z]{2}$/.test(value)) throw invalid(`country must be a two-letter ISO code such as "es", got "${value}".`);
  return value.toLowerCase();
}

/** A NUTS code (country code plus one to three letters or digits), lowercased; it must belong to the country. */
export function parseRegion(value: string, country: string): string {
  if (!/^[A-Za-z]{2}[A-Za-z0-9]{1,3}$/.test(value)) throw invalid(`region must be a NUTS code such as "es30", got "${value}".`);
  const region = value.toLowerCase();
  if (!region.startsWith(country)) throw invalid(`region must start with the country code "${country}", got "${value}".`);
  return region;
}

/** A 1-based page number; undefined is page 1. */
export function parsePage(value: number | undefined): number {
  if (value === undefined) return 1;
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE) throw invalid(`page must be a whole number from 1 to ${MAX_PAGE}, got ${String(value)}.`);
  return value;
}

/** A two-letter language code, lowercased; undefined is English. */
export function parseLang(value: string | undefined): string {
  if (value === undefined) return DEFAULT_LANG;
  if (!/^[A-Za-z]{2}$/.test(value)) throw invalid(`lang must be a two-letter language code such as "en", got "${value}".`);
  return value.toLowerCase();
}

/** A vacancy id as the portal writes it: opaque, URL-safe letters, digits, `-` and `_`. Refused when it could change the request path. */
export function offerId(value: string): string {
  const id = value.trim();
  if (!/^[A-Za-z0-9_-]{6,120}$/.test(id)) throw invalid(`"${value.slice(0, 60)}" is not a vacancy id; use the id a search returns.`);
  return id;
}

/** The API URL of one vacancy, in the language asked for (the portal falls back to the vacancy's own language). */
export function offerUrl(id: string, lang: string = DEFAULT_LANG): string {
  return `${API_BASE}/jv/id/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`;
}

/** The vacancy's page on the portal, for a person to open (it answers 200 and renders the vacancy in the web app). */
export function webUrl(id: string, lang: string = DEFAULT_LANG): string {
  return `${SITE}/eures/portal/jv-se/jv-details/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`;
}

/** Looks a filter value up in its table or says which values exist. */
function code<K extends string>(table: Readonly<Record<K, string>>, name: string, value: K | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!own(table, value)) throw invalid(`${name} must be one of ${Object.keys(table).join(", ")}, got "${String(value)}".`);
  return table[value];
}

/** The request for one page of a search. `sessionId` is the portal's own random per-visit value; it is random unless a test fixes it. */
export function searchRequest(query: SearchQuery & { sessionId?: string }): SearchRequest {
  const country = parseCountry(query.country ?? "es");
  const region = query.region === undefined ? undefined : parseRegion(query.region, country);
  const schedule = code(SCHEDULE_CODES, "schedule", query.schedule);
  const experience = code(EXPERIENCE_CODES, "experience", query.experience);
  const period = code(POSTED_WITHIN_CODES, "postedWithin", query.postedWithin);
  const keyword = query.keyword?.trim();
  return {
    url: `${API_BASE}/jv-search/search`,
    body: {
      resultsPerPage: PAGE_SIZE,
      page: parsePage(query.page),
      sortSearch: "MOST_RECENT",
      keywords: keyword ? [{ keyword, specificSearchCode: "EVERYWHERE" }] : [],
      publicationPeriod: period ?? null,
      occupationUris: [],
      skillUris: [],
      requiredExperienceCodes: experience ? [experience] : [],
      positionScheduleCodes: schedule ? [schedule] : [],
      sectorCodes: [],
      educationAndQualificationLevelCodes: [],
      positionOfferingCodes: [],
      locationCodes: [region ?? country],
      euresFlagCodes: [],
      otherBenefitsCodes: [],
      requiredLanguages: [],
      minNumberPost: null,
      sessionId: query.sessionId ?? globalThis.crypto.randomUUID(),
    },
  };
}
