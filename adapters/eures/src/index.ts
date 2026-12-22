import { type AdapterSession, defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";

/**
 * EURES connector, in progress.
 *
 * Reads, anonymously and read-only, what a visitor to the EURES portal sees: job vacancies across the EU/EEA, and one
 * vacancy. This slice only ships the building blocks, exported below: the request builders and the parsers for a
 * search answer and a vacancy answer. The manifest has no tools yet, and the package is `private`, so nothing is
 * published.
 */
/** Nothing to hold yet: no tool reads the portal in this slice. */
const session: AdapterSession = { healthcheck: async () => {}, close: async () => {} };

export default defineAdapter<AdapterSession>({
  id: ADAPTER_ID,
  displayName: "EURES",
  homepage: `${SITE}/eures`,
  // The portal's own JSON API, undocumented
  sourceKind: "private_api",
  category: "jobs",
  credentials: { fields: [] },
  tools: [],
  createSession: async () => session,
});

export { ADAPTER_ID, API_BASE, ATTRIBUTION, DEFAULT_LANG, MAX_PAGE, PAGE_SIZE, SITE } from "./ids.js";
export { parseOffer, parseSearch } from "./parse.js";
export type {
  Experience,
  OfferDetail,
  OfferExperience,
  OfferLanguageSkill,
  OfferSummary,
  PostedWithin,
  Schedule,
  SearchPage,
  SearchQuery,
  SearchRequest,
} from "./shapes.js";
export { redactContacts } from "./text.js";
export { EXPERIENCE_CODES, offerId, offerUrl, parseCountry, parseLang, parsePage, parseRegion, POSTED_WITHIN_CODES, SCHEDULE_CODES, searchRequest, webUrl } from "./urls.js";
