import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, SITE_ORIGIN, type InfojobsSession } from "./session.js";
import { getOffer } from "./tools/get-offer.js";
import { searchOffers } from "./tools/search-offers.js";

/**
 * InfoJobs connector.
 *
 * InfoJobs' developer API was not usable for this project, so this adapter reads
 * the same public JSON the website's own search page loads, anonymously, one
 * request per tool call and rate limited. Those endpoints are undocumented and
 * change without notice, so every field name belongs in `mappers.json` rather
 * than in code.
 *
 * There is no account in this version: no login, no cookies, nothing about the
 * operator is sent or read. Applying to an offer is not offered.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<InfojobsSession>({
  id: ADAPTER_ID,
  displayName: "InfoJobs",
  homepage: SITE_ORIGIN,
  sourceKind: "private_api",
  category: "other",
  country: "ES",
  // The search shape and its keyword, page and teleworking parameters were
  // captured and confirmed live on 2026-12-06, anonymously, as was the offer
  // detail shape.
  verifiedAt: "2026-12-06",
  credentials: { fields: [] },
  tools: [searchOffers, getOffer],
  createSession,
});
