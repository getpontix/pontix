import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN } from "./ids.js";
import { createSession, type IndeedSession } from "./session.js";
import { getOfferTool } from "./tools/get-offer.js";
import { searchOffersTool } from "./tools/search-offers.js";

/**
 * Indeed Spain connector.
 *
 * Reads, anonymously and read-only, what a visitor to es.indeed.com sees: job offers from a search (its first page;
 * the next ones need an account) and one offer. The site sits behind Cloudflare, so every call runs inside a page of
 * a real browser (`context.browser`), in the default window the owner can see; when the site shows its human check
 * the tools stop with `human_check_required` and the OWNER passes it by hand from the panel (`humanCheck`). Nothing
 * here clicks, solves, hides the automation, forges a token or copies a cookie out of the browser. The owner accepted
 * the robots and terms-of-service risk of reading the site this way, for personal, low-volume use.
 *
 * The pages carry their data as inline JSON, which the parsers read. When the markup changes the tools say
 * `upstream_changed` instead of answering with less than the page holds. When Indeed asks to sign in, the tools say
 * so (`upstream_unavailable`): the connector never signs in.
 *
 * Deliberately not here: signing in, the pages after the first, applying to an offer and company pages.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<IndeedSession>({
  id: ADAPTER_ID,
  displayName: "Indeed",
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

export { extractAssignedJson, INITIAL_DATA, JOB_CARDS } from "./blobs.js";
export { ADAPTER_ID, ATTRIBUTION, OFFER_LOCATION, ORIGIN, PAGE_SIZE } from "./ids.js";
export { type PageKind, pageKind } from "./page.js";
export { parseOffer, parseSearch } from "./parse.js";
export type { Offer, OfferSummary, PostedWithin, SearchPage, SearchQuery } from "./shapes.js";
export { redactContacts } from "./text.js";
export { offerPath, parseJobkey, POSTED_WITHIN_DAYS, searchPath, webUrl } from "./urls.js";
