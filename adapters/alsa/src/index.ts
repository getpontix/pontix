import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { createSession, type AlsaSession } from "./session.js";
import { getFarePackagesTool } from "./tools/get-fare-packages.js";
import { searchJourneysTool } from "./tools/search-journeys.js";
import { searchStationsTool } from "./tools/search-stations.js";

/**
 * ALSA connector.
 *
 * Reads, anonymously and read-only, what a visitor to alsa.es sees: stations,
 * the coach journeys between two of them on a date with their fares, and the
 * fare packages of a journey. The site sits behind bot protection that a plain
 * request never passes, so every call runs as a same-origin fetch inside a page
 * of a real browser (`context.browser`), which must be configured. Nothing here
 * forges a token, copies a cookie out of the browser or solves a challenge.
 *
 * Deliberately not here: signing in, your tickets, and buying.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<AlsaSession>({
  id: ADAPTER_ID,
  displayName: "ALSA",
  homepage: SITE,
  // The site's own, undocumented portal calls, read through a browser: the least stable kind of source.
  sourceKind: "browser_automation",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-11",
  credentials: { fields: [] },
  browserOrigins: [SITE],
  tools: [searchStationsTool, searchJourneysTool, getFarePackagesTool],
  createSession,
});
