import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, HOME, SITE } from "./ids.js";
import { createSession, type IdealistaSession } from "./session.js";
import { getListingTool } from "./tools/get-listing.js";
import { searchListingsTool } from "./tools/search-listings.js";

/**
 * idealista connector.
 *
 * Reads, anonymously and read-only, what a visitor to idealista.com sees: homes for rent or sale in a place, and one
 * listing's page. The site is protected by DataDome, so every call runs inside a page of a real browser
 * (`context.browser`), in the default window the owner can see; when the site shows its human check the tools stop
 * with `human_check_required` and the OWNER passes it by hand from the panel (`humanCheck`). Nothing here clicks,
 * solves, hides the automation, forges a token or copies a cookie out of the browser.
 *
 * The pages are server-rendered HTML (the site's robots.txt keeps `/ajax/*` off limits, so there is no JSON to call
 * and no place autocomplete), so the data is read from the markup. When the markup changes, the tools say
 * `upstream_changed` instead of answering with less than the page holds.
 *
 * Deliberately not here: signing in, favourites, contacting an advertiser, photos and place autocomplete.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<IdealistaSession>({
  id: ADAPTER_ID,
  displayName: "idealista",
  homepage: SITE,
  // The site's own pages, undocumented as an API, read from inside a real browser
  sourceKind: "private_api",
  category: "marketplace",
  country: "ES",
  verifiedAt: "2026-12-12",
  credentials: { fields: [] },
  browserOrigins: [SITE],
  humanCheck: { url: HOME, cookie: "datadome" },
  tools: [searchListingsTool, getListingTool],
  createSession,
});
