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
export const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024;
/** The biggest member, `stop_times.txt`, is about 22 MB of text. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const REQUIRED = ["stops", "trips", "stop_times"] as const;

function tooBig(detail: string): PontixError {
  return new PontixError(
    "upstream_changed",
    `The timetable archive is ${detail}, far past the expected size (cap ${MAX_ARCHIVE_BYTES} bytes)`,
    { adapterId: ADAPTER_ID },
  );
}

/** Reads the body, refusing up front by content-length and aborting as soon as the cap is passed. */
async function readCapped(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
    await response.body?.cancel();
    throw tooBig(`declared as ${declared} bytes`);
  }
  if (response.body === null) return Buffer.alloc(0);

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_ARCHIVE_BYTES) {
      await reader.cancel();
      throw tooBig("longer than the cap");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export async function loadTimetable(http: HttpClient): Promise<Gtfs> {
  const response = await http.request(TIMETABLE_PATH);
  const archive = await readCapped(response);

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
