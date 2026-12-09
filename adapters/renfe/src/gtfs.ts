import { forEachRow } from "./csv.js";

/**
 * Renfe's static timetable (GTFS), reduced to what the tools need.
 *
 * Only the columns that are used are kept, and `stop_times` (the large file)
 * is stored as compact per-trip arrays, so the parsed feed stays small next to
 * the text it came from.
 */

export interface Stop {
  readonly id: string;
  readonly name: string;
  /** `name` folded for matching: lower case, no accents, single spaces. */
  readonly folded: string;
}

export interface Trip {
  readonly id: string;
  readonly routeId: string;
  readonly serviceId: string;
  /** The train number, e.g. `00190`. */
  readonly shortName: string;
  readonly headsign: string;
}

export interface StopTime {
  readonly stopId: string;
  /** Seconds after midnight of the service day. GTFS allows more than 86400 for a trip that runs past midnight. */
  readonly arrival: number;
  readonly departure: number;
  /** GTFS `pickup_type`/`drop_off_type` 1 means the train does not take up / set down here. */
  readonly pickUp: boolean;
  readonly dropOff: boolean;
}

interface Calendar {
  /** Index 0 is Sunday, as `Date.getUTCDay()` counts. */
  readonly weekdays: readonly boolean[];
  readonly start: string;
  readonly end: string;
}

export interface Gtfs {
  readonly stops: ReadonlyMap<string, Stop>;
  readonly routes: ReadonlyMap<string, string>;
  readonly trips: ReadonlyMap<string, Trip>;
  readonly stopTimes: ReadonlyMap<string, readonly StopTime[]>;
  readonly calendars: ReadonlyMap<string, Calendar>;
  /** serviceId -> date (`YYYYMMDD`) -> 1 added, 2 removed. */
  readonly exceptions: ReadonlyMap<string, ReadonlyMap<string, 1 | 2>>;
  /** The first and last day any service runs, `YYYYMMDD`; empty strings when the feed has none. */
  readonly firstDay: string;
  readonly lastDay: string;
}

/** The files `parseGtfs` reads. All but `calendar` and `calendar_dates` are required. */
export const GTFS_FILES = ["stops", "routes", "trips", "stop_times", "calendar", "calendar_dates"] as const;
export type GtfsFiles = Readonly<Partial<Record<(typeof GTFS_FILES)[number], string>>>;

/** `H:MM:SS` or `HH:MM:SS` to seconds; `null` when it is not a time. Hours may exceed 23. */
export function parseTime(value: string): number | null {
  const match = /^(\d{1,3}):([0-5]\d):([0-5]\d)$/.exec(value);
  if (match === null) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/** Lower case, no accents, anything that is not a letter or digit becomes one space. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function parseGtfs(files: GtfsFiles): Gtfs {
  const stops = new Map<string, Stop>();
  forEachRow(files.stops ?? "", (row) => {
    const id = row("stop_id");
    const name = row("stop_name");
    if (id !== "" && name !== "") stops.set(id, { id, name, folded: fold(name) });
  });

  const routes = new Map<string, string>();
  forEachRow(files.routes ?? "", (row) => {
    const id = row("route_id");
    if (id !== "") routes.set(id, row("route_short_name") || row("route_long_name"));
  });

  const trips = new Map<string, Trip>();
  forEachRow(files.trips ?? "", (row) => {
    const id = row("trip_id");
    if (id === "") return;
    trips.set(id, {
      id,
      routeId: row("route_id"),
      serviceId: row("service_id"),
      shortName: row("trip_short_name"),
      headsign: row("trip_headsign"),
    });
  });

  // The rows of one trip are consecutive in practice, but nothing promises it,
  // so they are grouped and then put in stop order.
  const sequences = new Map<string, { sequence: number; time: StopTime }[]>();
  forEachRow(files.stop_times ?? "", (row) => {
    const tripId = row("trip_id");
    const stopId = row("stop_id");
    const departure = parseTime(row("departure_time"));
    const arrival = parseTime(row("arrival_time"));
    if (tripId === "" || stopId === "" || (departure === null && arrival === null)) return;

    const list = sequences.get(tripId) ?? [];
    list.push({
      sequence: Number(row("stop_sequence")),
      time: {
        stopId,
        arrival: arrival ?? (departure as number),
        departure: departure ?? (arrival as number),
        pickUp: row("pickup_type") !== "1",
        dropOff: row("drop_off_type") !== "1",
      },
    });
    sequences.set(tripId, list);
  });
  const stopTimes = new Map<string, readonly StopTime[]>();
  for (const [tripId, list] of sequences) {
    stopTimes.set(tripId, list.sort((a, b) => a.sequence - b.sequence).map((entry) => entry.time));
  }

  const calendars = new Map<string, Calendar>();
  let firstDay = "";
  let lastDay = "";
  forEachRow(files.calendar ?? "", (row) => {
    const id = row("service_id");
    if (id === "") return;
    const start = row("start_date");
    const end = row("end_date");
    calendars.set(id, {
      weekdays: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map(
        (day) => row(day) === "1",
      ),
      start,
      end,
    });
    if (start !== "" && (firstDay === "" || start < firstDay)) firstDay = start;
    if (end !== "" && end > lastDay) lastDay = end;
  });

  const exceptions = new Map<string, Map<string, 1 | 2>>();
  forEachRow(files.calendar_dates ?? "", (row) => {
    const id = row("service_id");
    const date = row("date");
    const type = row("exception_type");
    if (id === "" || date === "" || (type !== "1" && type !== "2")) return;
    const dates = exceptions.get(id) ?? new Map<string, 1 | 2>();
    dates.set(date, type === "1" ? 1 : 2);
    exceptions.set(id, dates);
    // Only an added day extends the span; a removed one says nothing is running.
    if (type === "1") {
      if (firstDay === "" || date < firstDay) firstDay = date;
      if (date > lastDay) lastDay = date;
    }
  });

  return { stops, routes, trips, stopTimes, calendars, exceptions, firstDay, lastDay };
}

/** `YYYY-MM-DD` as `YYYYMMDD`, or `null` when it is not a real calendar day. */
export function compactDate(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${match[1]}${match[2]}${match[3]}`;
}

/**
 * Whether a service runs on a day: `calendar_dates` wins over `calendar`
 * (type 2 removes the day, type 1 adds it even when `calendar` says no).
 */
export function runsOn(gtfs: Gtfs, serviceId: string, date: string): boolean {
  const exception = gtfs.exceptions.get(serviceId)?.get(date);
  if (exception === 1) return true;
  if (exception === 2) return false;

  const calendar = gtfs.calendars.get(serviceId);
  if (calendar === undefined || date < calendar.start || date > calendar.end) return false;
  const weekday = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))));
  return calendar.weekdays[weekday.getUTCDay()] === true;
}

/**
 * Stations whose id equals the query, otherwise whose name contains every word
 * of it, best first: exact name, then names that start with it, then the rest
 * alphabetically. A name that equals the query exactly stands alone, so
 * `Sevilla-Santa Justa` never drags in other stations.
 */
export function findStops(gtfs: Gtfs, query: string): Stop[] {
  const direct = gtfs.stops.get(query.trim());
  if (direct !== undefined) return [direct];

  const folded = fold(query);
  if (folded === "") return [];
  const words = folded.split(" ");

  const matches = [...gtfs.stops.values()].filter((stop) => words.every((word) => stop.folded.includes(word)));
  const exact = matches.filter((stop) => stop.folded === folded);
  if (exact.length > 0) return exact;

  const rank = (stop: Stop): number => (stop.folded.startsWith(folded) ? 0 : 1);
  return matches.sort((a, b) => rank(a) - rank(b) || a.folded.localeCompare(b.folded));
}

export interface TripOption {
  readonly trip: Trip;
  readonly origin: Stop;
  readonly destination: Stop;
  readonly departure: number;
  readonly arrival: number;
  /** The last stop of the whole trip, which is where the train says it is going. */
  readonly finalStop: Stop | undefined;
}

/**
 * Trips that run on `date`, call at one of `origins` and later at one of
 * `destinations`, earliest departure first. A trip that does not take up at the
 * origin or set down at the destination is skipped.
 *
 * Only trips whose service day is `date` are returned. A train that left the
 * evening before and is still running after midnight belongs to the previous
 * service day and is not listed.
 */
export function findTrips(
  gtfs: Gtfs,
  origins: readonly Stop[],
  destinations: readonly Stop[],
  date: string,
): TripOption[] {
  const originIds = new Set(origins.map((stop) => stop.id));
  const destinationIds = new Set(destinations.map((stop) => stop.id));
  const found: TripOption[] = [];

  for (const trip of gtfs.trips.values()) {
    if (!runsOn(gtfs, trip.serviceId, date)) continue;
    const times = gtfs.stopTimes.get(trip.id);
    if (times === undefined) continue;

    const from = times.findIndex((call) => originIds.has(call.stopId) && call.pickUp);
    if (from === -1) continue;
    const to = times.findIndex((call, index) => index > from && destinationIds.has(call.stopId) && call.dropOff);
    if (to === -1) continue;

    const origin = gtfs.stops.get((times[from] as StopTime).stopId);
    const destination = gtfs.stops.get((times[to] as StopTime).stopId);
    if (origin === undefined || destination === undefined) continue;
    const last = times[times.length - 1] as StopTime;
    found.push({
      trip,
      origin,
      destination,
      departure: (times[from] as StopTime).departure,
      arrival: (times[to] as StopTime).arrival,
      finalStop: gtfs.stops.get(last.stopId),
    });
  }

  return found.sort((a, b) => a.departure - b.departure || a.arrival - b.arrival);
}

/** Seconds after midnight as `HH:MM`, plus ` (+1d)` once it passes midnight. */
export function formatClock(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const rest = seconds - days * 86_400;
  const hh = String(Math.floor(rest / 3600)).padStart(2, "0");
  const mm = String(Math.floor((rest % 3600) / 60)).padStart(2, "0");
  return `${hh}:${mm}${days > 0 ? ` (+${days}d)` : ""}`;
}
