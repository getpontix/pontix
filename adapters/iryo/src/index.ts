import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, API, HOME, SITE } from "./ids.js";
import { createSession, type IryoSession } from "./session.js";
import { searchJourneysTool } from "./tools/search-journeys.js";
import { searchStationsTool } from "./tools/search-stations.js";

/**
 * iryo connector.
 *
 * Reads, anonymously and read-only, what a visitor to iryo.eu sees: stations,
 * and the train journeys between two of them on a date with their fares. The
 * site shows the Pontix browser a human check (Cloudflare's "Verify you are
 * human"), so every call runs inside a page of a real browser
 * (`context.browser`), in the default window the owner can see, and the OWNER
 * passes the check once, by hand, from the panel (`humanCheck`). When it comes
 * back the tools stop with `human_check_required`. Nothing here clicks, solves,
 * hides the automation, forges a token or copies a cookie out of the browser.
 *
 * Deliberately not here: signing in, your trips, and buying.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<IryoSession>({
  id: ADAPTER_ID,
  displayName: "iryo",
  homepage: SITE,
  // The site's own, undocumented API (a private API), called from inside a real browser
  sourceKind: "private_api",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-11",
  credentials: { fields: [] },
  browserOrigins: [SITE, API],
  humanCheck: { url: HOME, cookie: "cf_clearance" },
  tools: [searchStationsTool, searchJourneysTool],
  createSession,
});
