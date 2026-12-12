import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, HOME, SITE } from "./ids.js";
import { createSession, type TrainlineSession } from "./session.js";
import { searchJourneysTool } from "./tools/search-journeys.js";
import { searchStationsTool } from "./tools/search-stations.js";

/**
 * Trainline connector.
 *
 * Reads, anonymously and read-only, what a visitor to thetrainline.com sees: stations, and the train
 * journeys between two of them on a date with their fares, across the carriers Trainline sells (Renfe,
 * iryo, Ouigo and others). The site is protected by DataDome, so every call runs inside a page of a real browser
 * (`context.browser`), in the default window the owner can see; when the site shows its human check the
 * tools stop with `human_check_required` and the OWNER passes it by hand from the panel (`humanCheck`).
 * Nothing here clicks, solves, hides the automation, forges a token or copies a cookie out of the browser.
 *
 * Deliberately not here: signing in, your trips, railcards, return journeys and buying.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<TrainlineSession>({
  id: ADAPTER_ID,
  displayName: "Trainline",
  homepage: SITE,
  // The site's own, undocumented API (a private API), called from inside a real browser
  sourceKind: "private_api",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-12",
  credentials: { fields: [] },
  browserOrigins: [SITE],
  humanCheck: { url: HOME, cookie: "datadome" },
  tools: [searchStationsTool, searchJourneysTool],
  createSession,
});
