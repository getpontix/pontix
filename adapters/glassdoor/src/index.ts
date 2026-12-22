import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN } from "./ids.js";
import { createSession, type GlassdoorSession } from "./session.js";
import { getOfferTool } from "./tools/get-offer.js";
import { searchOffersTool } from "./tools/search-offers.js";

/**
 * Glassdoor Spain connector.
 *
 * Reads, anonymously and read-only, what a visitor to www.glassdoor.es sees: job offers from a search (its first page;
 * the next ones repeat it) and one offer. The site sits behind Cloudflare, so every call runs inside a page of a real
 * browser (`context.browser`), in the default window the owner can see; when the site shows its human check the tools
 * stop with `human_check_required` and the OWNER passes it by hand from the panel (`humanCheck`). Nothing here clicks,
 * solves, hides the automation, forges a token or copies a cookie out of the browser. The owner accepted the robots
 * and terms-of-service risk of reading the site this way, for personal, low-volume use.
 *
 * The pages carry their data as a Next.js flight, which the parsers read. When the markup changes the tools say
 * `upstream_changed` instead of answering with less than the page holds. The connector never signs in.
 *
 * Deliberately not here: signing in, the pages after the first, regions as a place, company pages and reviews.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<GlassdoorSession>({
  id: ADAPTER_ID,
  displayName: "Glassdoor",
  homepage: ORIGIN,
  // The site's own pages, undocumented as an API, read from inside a real browser
  sourceKind: "private_api",
  category: "jobs",
  credentials: { fields: [] },
  country: "ES",
  verifiedAt: "2026-12-22",
  browserOrigins: [ORIGIN],
  humanCheck: { url: `${ORIGIN}/`, cookie: "cf_clearance" },
  tools: [searchOffersTool, getOfferTool],
  createSession,
});

export { enclosingObject, jsonValueAfterKey, valueEnd } from "./blobs.js";
export { type Flight, readFlight } from "./flight.js";
export { ADAPTER_ID, ATTRIBUTION, isGlassdoorUrl, isListingId, ORIGIN, PAGE_SIZE, parseListingId } from "./ids.js";
export { type PageKind, pageKind } from "./page.js";
export { parseLocations, parseOffer, parseSearch } from "./parse.js";
export type { City, Location, Offer, OfferSummary, PostedWithin, Salary, SearchPage, SearchQuery } from "./shapes.js";
export { htmlToParagraphs, htmlToText, redactContacts } from "./text.js";
export { listingUrl, locationLookupPath, offerPath, POSTED_WITHIN_DAYS, searchPath, slugify, webUrl } from "./urls.js";
