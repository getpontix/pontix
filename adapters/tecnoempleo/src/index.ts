import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { createSession, type TecnoempleoSession } from "./session.js";
import { getOfferTool } from "./tools/get-offer.js";
import { searchOffersTool } from "./tools/search-offers.js";

/**
 * Tecnoempleo connector.
 *
 * Reads, anonymously and read-only, what a visitor to tecnoempleo.com sees: IT job offers in Spain, and one offer's
 * page. The site answers plain HTTP, so there is no browser. A results page is read from its offer cards and an offer
 * from the `JobPosting` data the page embeds; when either changes shape the tools say `upstream_changed` instead of
 * answering with less than the page holds. A bot-check page is reported as an error and never worked around.
 *
 * Deliberately not here: signing in, applying to an offer, saved offers and company pages.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<TecnoempleoSession>({
  id: ADAPTER_ID,
  displayName: "Tecnoempleo",
  homepage: SITE,
  // The site's own pages, undocumented as an API
  sourceKind: "private_api",
  category: "jobs",
  country: "ES",
  verifiedAt: "2026-12-21",
  credentials: { fields: [] },
  tools: [searchOffersTool, getOfferTool],
  createSession,
});

export { ADAPTER_ID, ATTRIBUTION, PAGE_SIZE, SITE } from "./ids.js";
export { parseOfferPage, parseSearchPage } from "./parse.js";
export type { ExperienceLevel, OfferDetail, OfferLocation, OfferSummary, RemoteMode, Salary, SearchPage, SearchQuery } from "./shapes.js";
export { redactContacts } from "./text.js";
export { EXPERIENCE_CODES, MAX_PAGE, offerId, offerUrl, parseOfferUrl, PROVINCE_NAMES, provinceCode, REMOTE_CODES, searchUrl } from "./urls.js";
