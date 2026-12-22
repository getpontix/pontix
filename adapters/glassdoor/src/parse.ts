import { enclosingObject, jsonValueAfterKey } from "./blobs.js";
import { readFlight } from "./flight.js";
import { ATTRIBUTION, isListingId } from "./ids.js";
import type { Location, Offer, OfferSummary, Salary, SearchPage } from "./shapes.js";
import { htmlToParagraphs, htmlToText, linksToText, redactContacts } from "./text.js";
import { listingUrl } from "./urls.js";

/**
 * Reads what a Glassdoor page carries into the shapes in `shapes.ts`. The data is not documented, so every member is
 * read defensively: a missing or oddly typed one is left undefined (or an empty list) and nothing here throws. The free
 * text an advertiser wrote goes through `redactContacts`.
 */

/** Only the first page of results is available without an account: page 2 repeats page 1 (checked 2026-12-22). */
const FIRST_PAGE_NOTE = "Only the first page of results (up to 30 offers) is available without signing in to Glassdoor, so this is not the whole search; narrow it with a keyword, a city or postedWithin.";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const positive = (value: unknown): number | undefined => {
  const n = num(value);
  return n !== undefined && n > 0 ? n : undefined;
};
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const child = (value: unknown, key: string): Json => (isObject(value) && isObject(value[key]) ? value[key] : {});

/** Short advertiser markup to one line of plain text with contacts redacted. */
const clean = (value: unknown): string | undefined => {
  const text = str(value);
  if (text === undefined) return undefined;
  return redactContacts(htmlToText(linksToText(text))) || undefined; // one decoding pass: linksToText keeps entities
};

const cleanList = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap((item) => clean(item) ?? []) : []);

/** The pay a listing shows: the period the site names and the three figures, when there is a period and at least one figure. */
function salary(...sources: Json[]): Salary | undefined {
  for (const source of sources) {
    const period = str(source.payPeriod);
    const pay = child(source, "payPeriodAdjustedPay");
    const [min, median, max] = [positive(pay.p10), positive(pay.p50), positive(pay.p90)];
    if (period === undefined || (min === undefined && median === undefined && max === undefined)) continue;
    return { period, currency: str(source.payCurrency), min, median, max, source: str(source.salarySource) };
  }
  return undefined;
}

/** The cities an autocomplete answer lists. Anything that is not a city with an id and a name is skipped. */
export function parseLocations(json: string): Location[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry: unknown) => {
    if (!isObject(entry) || entry.locationType !== "C") return [];
    const id = positive(entry.id);
    const name = clean(entry.label) ?? clean(entry.locationName) ?? clean(entry.cityName);
    if (id === undefined || !Number.isInteger(id) || name === undefined) return [];
    return [{ id, name, region: clean(entry.stateName), country: str(entry.country2LetterIso) }];
  });
}

/** A search page. An answer that holds no listings is an empty page, not an error: the caller classifies the page first. */
export function parseSearch(html: string): SearchPage {
  const { json } = readFlight(html);
  const listings = jsonValueAfterKey(json, "jobListings", Array.isArray);
  const offers: OfferSummary[] = objects(listings).flatMap((entry) => {
    const view = child(entry, "jobview");
    const header = child(view, "header");
    const job = child(view, "job");
    const raw = job.listingId;
    // A number past 2^53 loses digits in JSON.parse, so it is not an id: the header's own links hold the exact digits.
    const id = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : idInLinks(header.jobLink, header.seoJobLink);
    if (id === undefined || !isListingId(id)) return [];
    return [
      {
        id,
        title: clean(header.jobTitleText) ?? clean(job.jobTitleText),
        company: clean(header.employerNameFromSearch) ?? clean(child(header, "employer").name),
        location: clean(header.locationName),
        postedAgoDays: num(header.ageInDays),
        easyApply: header.easyApply === true,
        sponsored: header.isSponsoredJob === true,
        salary: salary(header),
        snippet: Array.isArray(job.descriptionFragmentsText) ? clean(job.descriptionFragmentsText.filter((part) => typeof part === "string").join(" ")) : undefined,
        url: listingUrl(header.seoJobLink, id),
      },
    ];
  });
  const total = /"totalJobsCount":(\d+)/.exec(json);
  return { attribution: ATTRIBUTION, count: total?.[1] === undefined ? undefined : Number(total[1]), shown: offers.length, offers, note: FIRST_PAGE_NOTE };
}

/** The job the page selected: the object that holds the description (or, failing that, the listing details). */
function selectedJob(json: string): Json | undefined {
  for (const key of ["jobDescription", "jobListingDetails"]) {
    const at = json.indexOf(`"${key}":`);
    if (at === -1) continue;
    const found = enclosingObject(json, at, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

const LINK_ID = /[?&](?:jobListingId|jl)=(\d+)/;

/** The listing id a link of the page carries (`jobListingId=` in the tracking link, `jl=` in the public one), first link first. */
function idInLinks(...links: unknown[]): string | undefined {
  for (const link of links) {
    const found = typeof link === "string" ? LINK_ID.exec(link) : null;
    if (found?.[1] !== undefined && isListingId(found[1])) return found[1];
  }
  return undefined;
}

/** The listing id of the selected job: its own `listingId`, else the `jobListingId` its link carries. */
function listingIdOf(job: Json, details: Json): string | undefined {
  const own = job.listingId;
  if (typeof own === "number" && Number.isSafeInteger(own)) return String(own);
  if (typeof own === "string" && isListingId(own)) return own;
  return idInLinks(job.jobLink, details.jobLink);
}

/** The description's HTML: a text row when the data refers to one (`$<id>`), otherwise the string itself. */
function descriptionHtml(value: unknown, chunks: ReadonlyMap<string, string>): string | undefined {
  const text = str(value);
  if (text === undefined) return undefined;
  const ref = /^\$([0-9a-f]+)$/.exec(text);
  return ref?.[1] === undefined ? text : chunks.get(ref[1]);
}

/**
 * The job the page selected, or undefined when it selected none or another one than `listingId` (an unknown id leaves
 * the page showing the first result's detail, so the id is compared, never assumed).
 */
export function parseOffer(html: string, listingId: string): Offer | undefined {
  const { json, chunks } = readFlight(html);
  const job = selectedJob(json);
  if (job === undefined) return undefined;
  const details = child(job, "jobListingDetails");
  const id = listingIdOf(job, details);
  if (id === undefined || id !== listingId.trim()) return undefined;
  const header = descriptionHtml(job.jobDescription, chunks);
  const description = header === undefined ? undefined : redactContacts(htmlToParagraphs(linksToText(header))) || undefined;
  const title = clean(job.jobTitle) ?? clean(details.jobTitleText);
  if (title === undefined && description === undefined) return undefined;
  const skills = child(details, "indeedJobAttribute");
  return {
    id,
    title,
    company: clean(job.employerName) ?? clean(details.employerNameFromSearch) ?? clean(child(details, "employer").name),
    location: clean(job.locationName) ?? clean(details.locationName),
    postedAgoDays: num(details.ageInDays),
    easyApply: job.isEasyApply === true || details.easyApply === true,
    expired: job.expired === true || details.expired === true,
    salary: salary(job, details),
    skills: cleanList(skills.skillsLabel),
    education: cleanList(skills.educationLabel),
    employerRating: num(child(job, "companyRatings").overallRating) ?? num(job.employerRating) ?? num(child(child(details, "employer"), "ratings").overallRating),
    description,
    url: listingUrl(job.seoJobLink ?? details.seoJobLink, id),
  };
}
