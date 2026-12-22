import { type AdapterSession, defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN } from "./ids.js";

/**
 * Glassdoor Spain connector, in progress.
 *
 * Reads, anonymously and read-only, what a visitor to www.glassdoor.es sees: job offers from a search (its first page;
 * the next ones repeat it) and one offer. This slice only ships the building blocks, exported below: the URL builders,
 * the Next.js flight decoder, the page classifier and the parsers for the city autocomplete, a search page and an offer
 * page. The manifest has no tools yet, and the package is `private`, so nothing is published.
 */
/** Nothing to hold yet: no tool reads the site in this slice. */
const session: AdapterSession = { healthcheck: async () => {}, close: async () => {} };

export default defineAdapter<AdapterSession>({
  id: ADAPTER_ID,
  displayName: "Glassdoor",
  homepage: ORIGIN,
  // The site's own pages, undocumented as an API, read from inside a real browser
  sourceKind: "private_api",
  category: "jobs",
  credentials: { fields: [] },
  browserOrigins: [ORIGIN],
  tools: [],
  createSession: async () => session,
});

export { enclosingObject, jsonValueAfterKey, valueEnd } from "./blobs.js";
export { type Flight, readFlight } from "./flight.js";
export { ADAPTER_ID, ATTRIBUTION, isGlassdoorUrl, isListingId, ORIGIN, parseListingId } from "./ids.js";
export { type PageKind, pageKind } from "./page.js";
export { parseLocations, parseOffer, parseSearch } from "./parse.js";
export type { City, Location, Offer, OfferSummary, PostedWithin, Salary, SearchPage, SearchQuery } from "./shapes.js";
export { htmlToParagraphs, htmlToText, redactContacts } from "./text.js";
export { listingUrl, locationLookupPath, offerPath, POSTED_WITHIN_DAYS, searchPath, slugify, webUrl } from "./urls.js";
