import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";
import { createSession, type RenfeSession } from "./session.js";
import { searchStationsTool } from "./tools/search-stations.js";
import { searchTripsTool } from "./tools/search-trips.js";
import { serviceAlertsTool } from "./tools/service-alerts.js";
import { trainStatusTool } from "./tools/train-status.js";

/**
 * Renfe connector.
 *
 * Reads the open data Renfe publishes on data.renfe.com under CC BY 4.0: the
 * static timetable (GTFS) of its long-distance, high-speed and medium-distance
 * trains, and the real-time feeds (GTFS-RT, JSON). Anonymous and read-only.
 *
 * Deliberately not here: fares and everything about your own trips. Neither is
 * in the open data, and the only way to them is the signed-in website, behind
 * a login and bot protection that this project does not work around.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<RenfeSession>({
  id: ADAPTER_ID,
  displayName: "Renfe",
  homepage: "https://data.renfe.com",
  // Published, documented open data from the operator itself: the closest of the
  // four kinds, and the most stable one.
  sourceKind: "official_api",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-10",
  credentials: { fields: [] },
  tools: [searchStationsTool, searchTripsTool, trainStatusTool, serviceAlertsTool],
  createSession,
});
