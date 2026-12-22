import { extractAssignedJson, INITIAL_DATA, JOB_CARDS } from "./blobs.js";
import { ATTRIBUTION } from "./ids.js";
import type { Offer, OfferSummary, SearchPage } from "./shapes.js";
import { htmlToText, linksToText, redactContacts } from "./text.js";
import { webUrl } from "./urls.js";

/**
 * Reads the two JSON documents of an Indeed page into the shapes in `shapes.ts`. They are not documented, so every
 * member is read defensively: a missing or oddly typed one is left undefined (or an empty list) and nothing here
 * throws. The free text an advertiser wrote goes through `redactContacts`.
 */

/** Characters a search snippet keeps. */
const SNIPPET_LENGTH = 300;

/** Only the first page of results is available without an account: page 2 redirects to the sign-in. */
const FIRST_PAGE_NOTE = "Only the first page of results is available without signing in to Indeed, so this is not the whole search; narrow it with a keyword, a place or postedWithin.";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : []);
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const child = (value: unknown, key: string): Json => (isObject(value) && isObject(value[key]) ? value[key] : {});

/** Epoch milliseconds to `yyyy-mm-dd` (UTC). */
function date(value: unknown): string | undefined {
  const ms = num(value);
  if (ms === undefined) return undefined;
  const parsed = new Date(ms);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString().slice(0, 10);
}

/** Advertiser markup to one line of plain text with contacts redacted. */
const clean = (value: unknown): string | undefined => {
  const text = str(value);
  if (text === undefined) return undefined;
  return redactContacts(htmlToText(linksToText(text))) || undefined; // one decoding pass: linksToText keeps entities
};

/** The first `SNIPPET_LENGTH` characters, cut at a word, with `…` when something was left out. */
function snippet(text: string | undefined): string | undefined {
  if (text === undefined || text.length <= SNIPPET_LENGTH) return text;
  const cut = text.slice(0, SNIPPET_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > SNIPPET_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const JOBKEY = /^[0-9a-f]{16}$/i;

const initialData = (html: string): Json => {
  const data = extractAssignedJson(html, INITIAL_DATA);
  return isObject(data) ? data : {};
};

/** A search page. An answer that holds no cards is an empty page, not an error: the caller classifies the page first. */
export function parseSearch(html: string): SearchPage {
  const model = child(child(extractAssignedJson(html, JOB_CARDS), "metaData"), "mosaicProviderJobCardsModel");
  const offers: OfferSummary[] = objects(model.results).flatMap((card) => {
    const id = str(card.jobkey);
    if (id === undefined || !JOBKEY.test(id)) return [];
    const key = id.toLowerCase();
    return [
      {
        id: key,
        title: clean(card.displayTitle) ?? clean(card.title),
        company: clean(card.company),
        location: clean(card.formattedLocation),
        remote: card.remoteLocation === true,
        postedAt: date(card.pubDate) ?? date(card.createDate),
        postedAgo: str(card.formattedRelativeTime),
        jobTypes: strings(card.jobTypes),
        salary: clean(child(card, "salarySnippet").text),
        snippet: snippet(clean(card.snippet)),
        sponsored: card.sponsored === true,
        url: webUrl(key),
      },
    ];
  });
  return { attribution: ATTRIBUTION, count: num(initialData(html).totalJobCount), shown: offers.length, offers, note: FIRST_PAGE_NOTE };
}

/** The salary an offer's `salaryInfoModel` states, in whichever of the text members it uses (the model is not documented). */
function salary(model: Json): string | undefined {
  for (const key of ["salaryText", "text", "formattedSalary"]) {
    const text = clean(model[key]);
    if (text !== undefined) return text;
  }
  return undefined;
}

/** The labels of an offer's `benefitsModel`: every list in it holds either objects with a `label` or plain strings. */
function benefits(model: Json): string[] {
  return Object.values(model)
    .filter(Array.isArray)
    .flatMap((list) => list.flatMap((item: unknown) => clean(isObject(item) ? item.label : item) ?? []));
}

/**
 * The offer the page opened through `vjk`, or undefined when it opened none (an unknown key leaves the answer
 * without it) or opened another one than `jobkey`.
 */
export function parseOffer(html: string, jobkey: string): Offer | undefined {
  const body = child(child(initialData(html), "autoOpenTwoPaneViewjobResponse"), "body");
  const key = str(body.jobKey)?.toLowerCase();
  if (key === undefined || key !== jobkey.toLowerCase()) return undefined;
  const info = child(child(body, "jobInfoWrapperModel"), "jobInfoModel");
  const header = child(info, "jobInfoHeaderModel");
  const description = clean(info.sanitizedJobDescription);
  const title = clean(header.jobTitle);
  if (title === undefined && description === undefined) return undefined;
  return {
    id: key,
    title,
    company: clean(header.companyName),
    location: clean(header.formattedLocation),
    jobType: clean(child(info, "jobMetadataHeaderModel").jobType),
    salary: salary(child(body, "salaryInfoModel")),
    benefits: benefits(child(body, "benefitsModel")),
    description,
    url: webUrl(key),
  };
}
