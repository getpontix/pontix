import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { createSession, type EuresSession } from "./session.js";
import { getOfferTool } from "./tools/get-offer.js";
import { searchOffersTool } from "./tools/search-offers.js";

/**
 * EURES connector.
 *
 * Reads, anonymously and read-only, what a visitor to the EURES portal sees: job vacancies across the EU/EEA, and one
 * vacancy. It calls the JSON API the portal's own web app uses, over plain HTTP, so there is no browser. When an
 * answer no longer has the expected shape the tools say `upstream_changed` instead of answering with less than the
 * portal holds. Recruiter contact details (`personContacts`) are never read, and emails and phone numbers in the
 * vacancy text are replaced by `[redacted]`.
 *
 * Deliberately not here: signing in, applying to a vacancy, CVs and alerts.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<EuresSession>({
  id: ADAPTER_ID,
  displayName: "EURES",
  homepage: `${SITE}/eures`,
  // The portal's own JSON API, undocumented
  sourceKind: "private_api",
  category: "jobs",
  verifiedAt: "2026-12-22",
  credentials: { fields: [] },
  tools: [searchOffersTool, getOfferTool],
  createSession,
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
