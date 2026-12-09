import { PontixError } from "@pontix/core/adapter";
import { findStops, type Gtfs, type Stop } from "./gtfs.js";
import { ADAPTER_ID } from "./ids.js";

/** How many stations one name may stand for. `Madrid` is a handful; this stops a one-letter query from being "every station". */
const MAX_RESOLVED = 25;

/**
 * Turns a station id or a name into the stations it means, or says so.
 *
 * An unknown station is `invalid_input` with the way out in the message, so a
 * model that guessed a name is told to search instead of reading "no trips".
 */
export function resolveStations(gtfs: Gtfs, query: string, role: string): Stop[] {
  const found = findStops(gtfs, query);
  if (found.length === 0) {
    throw new PontixError(
      "invalid_input",
      `No Renfe station matches ${role} "${query}". Use renfe_search_stations to find the exact name or id.`,
      { adapterId: ADAPTER_ID },
    );
  }
  if (found.length > MAX_RESOLVED) {
    throw new PontixError(
      "invalid_input",
      `${role} "${query}" matches ${found.length} stations. Use a longer name, or an id from renfe_search_stations.`,
      { adapterId: ADAPTER_ID },
    );
  }
  return found;
}
