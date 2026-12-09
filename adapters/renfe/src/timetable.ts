import { PontixError, type HttpClient } from "@pontix/core/adapter";
import { GTFS_FILES, parseGtfs, type Gtfs, type GtfsFiles } from "./gtfs.js";
import { ADAPTER_ID } from "./ids.js";
import { readZipText } from "./zip.js";

/**
 * Long-distance, high-speed and medium-distance trains (AV, LD, MD). The
 * Cercanías (commuter) feed is a 16 MB archive that unpacks to about 300 MB of
 * stop times, which does not fit a connector that keeps its index in memory, so
 * it is not read.
 */
export const TIMETABLE_PATH = "/gtransit/Fichero_AV_LD/google_transit.zip";

/** The archive is about 0.7 MB; anything past this is not the file this was written for. */
const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024;
/** The biggest member, `stop_times.txt`, is about 22 MB of text. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const REQUIRED = ["stops", "trips", "stop_times"] as const;

export async function loadTimetable(http: HttpClient): Promise<Gtfs> {
  const response = await http.request(TIMETABLE_PATH);
  const archive = Buffer.from(await response.arrayBuffer());
  if (archive.length > MAX_ARCHIVE_BYTES) {
    throw new PontixError("upstream_changed", `The timetable archive is ${archive.length} bytes, far past the expected size`, {
      adapterId: ADAPTER_ID,
    });
  }

  const wanted = GTFS_FILES.map((name) => `${name}.txt`);
  const text = readZipText(archive, wanted, MAX_FILE_BYTES);
  const files: Partial<Record<(typeof GTFS_FILES)[number], string>> = {};
  for (const name of GTFS_FILES) {
    const content = text.get(`${name}.txt`);
    if (content !== undefined) files[name] = content;
  }
  for (const name of REQUIRED) {
    if (files[name] === undefined) {
      throw new PontixError("upstream_changed", `The timetable archive has no ${name}.txt`, { adapterId: ADAPTER_ID });
    }
  }

  const gtfs = parseGtfs(files as GtfsFiles);
  if (gtfs.stops.size === 0 || gtfs.trips.size === 0) {
    throw new PontixError("upstream_changed", "The timetable archive has no stations or no trips", {
      adapterId: ADAPTER_ID,
    });
  }
  return gtfs;
}
