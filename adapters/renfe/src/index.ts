import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";
import { createSession, type RenfeSession } from "./session.js";
import { searchStationsTool } from "./tools/search-stations.js";
import { searchFaresTool } from "./tools/search-fares.js";
import { searchTripsTool } from "./tools/search-trips.js";
import { serviceAlertsTool } from "./tools/service-alerts.js";
import { trainStatusTool } from "./tools/train-status.js";

/**
 * Renfe connector.
 *
 * Reads two things, anonymously and read-only. The open data Renfe publishes on
 * data.renfe.com under CC BY 4.0: the static timetable (GTFS) of its long-distance,
 * high-speed and medium-distance trains, and the real-time feeds (GTFS-RT, JSON).
 * And the prices of one-way journeys, from the public sales site (venta.renfe.com),
 * the way a visitor with no account sees them.
 *
 * Deliberately not here: your own trips, login and buying. The sales site is read
 * as a visitor reads it: a waiting queue (Queue-it) is reported and never waited
 * in or got around, and nothing here defeats a challenge.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<RenfeSession>({
  id: ADAPTER_ID,
  displayName: "Renfe",
  homepage: "https://data.renfe.com",
  // The timetable and the feeds are published open data, but fares come from the
  // sales site's own, undocumented DWR calls, and that is the part that can break
  // without warning: the connector is labelled by its least stable source.
  sourceKind: "private_api",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-10",
  credentials: { fields: [] },
  tools: [searchStationsTool, searchTripsTool, searchFaresTool, trainStatusTool, serviceAlertsTool],
  createSession,
});
