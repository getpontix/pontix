import { type AdapterSession, defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN } from "./ids.js";

/**
 * Indeed Spain connector, in progress.
 *
 * Reads, anonymously and read-only, what a visitor to es.indeed.com sees: job offers from a search (its first page;
 * the next ones need an account) and one offer. This slice only ships the building blocks, exported below: the URL
 * builders, the page classifier and the parsers for a search page and an offer page. The manifest has no tools yet,
 * and the package is `private`, so nothing is published.
 */
/** Nothing to hold yet: no tool reads the site in this slice. */
const session: AdapterSession = { healthcheck: async () => {}, close: async () => {} };

export default defineAdapter<AdapterSession>({
  id: ADAPTER_ID,
  displayName: "Indeed",
  homepage: ORIGIN,
  // The site's own pages, undocumented as an API, read from inside a real browser
  sourceKind: "private_api",
  category: "jobs",
  credentials: { fields: [] },
  browserOrigins: [ORIGIN],
  tools: [],
  createSession: async () => session,
});

export { extractAssignedJson, INITIAL_DATA, JOB_CARDS } from "./blobs.js";
export { ADAPTER_ID, ATTRIBUTION, OFFER_LOCATION, ORIGIN, PAGE_SIZE } from "./ids.js";
export { type PageKind, pageKind } from "./page.js";
export { parseOffer, parseSearch } from "./parse.js";
export type { Offer, OfferSummary, PostedWithin, SearchPage, SearchQuery } from "./shapes.js";
export { redactContacts } from "./text.js";
export { offerPath, parseJobkey, POSTED_WITHIN_DAYS, searchPath, webUrl } from "./urls.js";
