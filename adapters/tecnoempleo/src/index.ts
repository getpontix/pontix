import { type AdapterSession, defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";

/**
 * Tecnoempleo connector, in progress.
 *
 * Reads, anonymously and read-only, what a visitor to tecnoempleo.com sees: IT job offers in Spain, and one offer's
 * page. This slice only ships the building blocks, exported below: the search URLs and the parsers for a results
 * page and an offer page. The manifest has no tools yet, and the package is `private`, so nothing is published.
 */
/** Nothing to hold yet: no tool reads the site in this slice. */
const session: AdapterSession = { healthcheck: async () => {}, close: async () => {} };

export default defineAdapter<AdapterSession>({
  id: ADAPTER_ID,
  displayName: "Tecnoempleo",
  homepage: SITE,
  // The site's own pages, undocumented as an API
  sourceKind: "private_api",
  category: "jobs",
  country: "ES",
  credentials: { fields: [] },
  tools: [],
  createSession: async () => session,
});

export { ADAPTER_ID, ATTRIBUTION, PAGE_SIZE, SITE } from "./ids.js";
export { parseOfferPage, parseSearchPage } from "./parse.js";
export type { ExperienceLevel, OfferDetail, OfferLocation, OfferSummary, RemoteMode, Salary, SearchPage, SearchQuery } from "./shapes.js";
export { redactContacts } from "./text.js";
export { EXPERIENCE_CODES, MAX_PAGE, offerId, offerUrl, parseOfferUrl, PROVINCE_NAMES, provinceCode, REMOTE_CODES, searchUrl } from "./urls.js";
