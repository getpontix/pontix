import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { createSession, type FotocasaSession } from "./session.js";
import { getListingTool } from "./tools/get-listing.js";
import { searchListingsTool } from "./tools/search-listings.js";

/**
 * Fotocasa connector.
 *
 * Reads, anonymously and read-only, what a visitor to fotocasa.es sees: homes for rent or sale in a place, and one
 * listing's page. Unlike idealista, the site answers plain HTTP, so there is no browser and no human check. Its
 * pages embed the data they render from as JSON, and that JSON is what is read, so there is no HTML to scrape;
 * when it changes shape the tools say `upstream_changed` instead of answering with less than the page holds.
 *
 * Only `/es/` listing and detail pages are requested, which the site's robots.txt allows; `/buscar/` and the
 * internal gateways stay untouched. The place autocomplete is one of those gateways and is not used: the place is
 * the slug the site's URLs spell.
 *
 * Deliberately not here: signing in, favourites, contacting an advertiser, photos and place search.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<FotocasaSession>({
  id: ADAPTER_ID,
  displayName: "Fotocasa",
  homepage: SITE,
  // The site's own pages, undocumented as an API
  sourceKind: "private_api",
  category: "marketplace",
  country: "ES",
  verifiedAt: "2026-12-13",
  credentials: { fields: [] },
  tools: [searchListingsTool, getListingTool],
  createSession,
});
