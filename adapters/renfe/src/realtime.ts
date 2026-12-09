import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * Renfe's real-time feeds (GTFS-RT as JSON), read defensively.
 *
 * The feeds are Protocol Buffers rendered as JSON, so 64-bit numbers arrive as
 * strings and any field may be missing. Nothing here trusts a shape: a value
 * that is not what it should be reads as absent, and only a document that is
 * not a feed at all is an error.
 */

export type FeedName = "trip_updates" | "trip_updates_LD" | "vehicle_positions" | "alerts";

export const FEED_PATHS: Readonly<Record<FeedName, string>> = {
  trip_updates: "/trip_updates.json",
  trip_updates_LD: "/trip_updates_LD.json",
  vehicle_positions: "/vehicle_positions.json",
  alerts: "/alerts.json",
};

/**
 * A delay this large is not a delay. Renfe's Cercanías feed has been seen
 * reporting almost exactly a day early (`-85560`) for trains on time, so a
 * figure past this is dropped instead of told to a traveller.
 */
const MAX_PLAUSIBLE_DELAY_S = 12 * 3600;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function delay(value: unknown): number | undefined {
  const seconds = num(value);
  return seconds !== undefined && Math.abs(seconds) <= MAX_PLAUSIBLE_DELAY_S ? seconds : undefined;
}

/**
 * The entities of a feed, or `upstream_changed` when the document is not a
 * GTFS-RT one. An empty or missing entity list is a real, quiet feed only when
 * the document carries a GTFS-RT `header`; without one it is something else.
 */
function entities(payload: unknown, feed: FeedName): { entities: unknown[]; timestamp: number | undefined } {
  const root = record(payload);
  const header = record(root?.["header"]);
  const raw = root?.["entity"];
  const quiet = raw === undefined || (Array.isArray(raw) && raw.length === 0);
  const valid = root !== undefined && (quiet ? header !== undefined : Array.isArray(raw));
  if (!valid) {
    throw new PontixError("upstream_changed", `Renfe's ${feed} feed is not a GTFS-RT document`, { adapterId: ADAPTER_ID });
  }
  return { entities: list(raw), timestamp: num(header?.["timestamp"]) };
}

/** Throws `upstream_changed` unless the payload is a GTFS-RT document. */
export function assertFeed(payload: unknown, feed: FeedName): void {
  entities(payload, feed);
}

export interface StopEstimate {
  readonly stopId: string;
  /** Unix seconds. */
  readonly time: number | undefined;
  /** Seconds, negative when early. */
  readonly delay: number | undefined;
}

export interface TripUpdate {
  readonly tripId: string;
  /** Seconds the train is late by overall, negative when early. */
  readonly delay: number | undefined;
  readonly stops: readonly StopEstimate[];
}

export function parseTripUpdates(payload: unknown, feed: FeedName): { updates: TripUpdate[]; timestamp: number | undefined } {
  const parsed = entities(payload, feed);
  const updates: TripUpdate[] = [];
  for (const entity of parsed.entities) {
    const update = record(record(entity)?.["tripUpdate"]);
    const tripId = text(record(update?.["trip"])?.["tripId"]);
    if (update === undefined || tripId === undefined) continue;

    const stops: StopEstimate[] = [];
    for (const raw of list(update["stopTimeUpdate"])) {
      const stop = record(raw);
      const stopId = text(stop?.["stopId"]);
      if (stop === undefined || stopId === undefined) continue;
      const event = record(stop["arrival"]) ?? record(stop["departure"]);
      stops.push({ stopId, time: num(event?.["time"]), delay: delay(event?.["delay"]) });
    }
    updates.push({ tripId, delay: delay(update["delay"]), stops });
  }
  return { updates, timestamp: parsed.timestamp };
}

export interface VehiclePosition {
  readonly tripId: string;
  readonly latitude: number;
  readonly longitude: number;
  /** `STOPPED_AT`, `INCOMING_AT` or `IN_TRANSIT_TO`, as the feed says. */
  readonly status: string | undefined;
  readonly stopId: string | undefined;
  readonly time: number | undefined;
}

export function parseVehiclePositions(payload: unknown): VehiclePosition[] {
  const out: VehiclePosition[] = [];
  for (const entity of entities(payload, "vehicle_positions").entities) {
    const vehicle = record(record(entity)?.["vehicle"]);
    const tripId = text(record(vehicle?.["trip"])?.["tripId"]);
    const position = record(vehicle?.["position"]);
    const latitude = num(position?.["latitude"]);
    const longitude = num(position?.["longitude"]);
    if (vehicle === undefined || tripId === undefined || latitude === undefined || longitude === undefined) continue;
    out.push({
      tripId,
      latitude,
      longitude,
      status: text(vehicle["currentStatus"]),
      stopId: text(vehicle["stopId"]),
      time: num(vehicle["timestamp"]),
    });
  }
  return out;
}

export interface Alert {
  readonly id: string;
  readonly header: string | undefined;
  readonly text: string;
  /** Unix seconds; `undefined` when open-ended. */
  readonly start: number | undefined;
  readonly end: number | undefined;
  readonly routeIds: readonly string[];
  readonly stopIds: readonly string[];
}

/** Spanish first, then whatever the feed has. */
function translated(value: unknown): string | undefined {
  const translations = list(record(value)?.["translation"]).flatMap((entry) => {
    const item = record(entry);
    const body = text(item?.["text"]);
    return body === undefined ? [] : [{ body, language: text(item?.["language"]) }];
  });
  return (translations.find((entry) => entry.language === "es") ?? translations[0])?.body;
}

export function parseAlerts(payload: unknown): Alert[] {
  const out: Alert[] = [];
  for (const entity of entities(payload, "alerts").entities) {
    const raw = record(entity);
    const alert = record(raw?.["alert"]);
    const body = translated(alert?.["descriptionText"]) ?? translated(alert?.["headerText"]);
    if (alert === undefined || body === undefined) continue;

    const period = record(list(alert["activePeriod"])[0]);
    const informed = list(alert["informedEntity"]).map(record);
    out.push({
      id: text(raw?.["id"]) ?? body.slice(0, 32),
      header: translated(alert["headerText"]),
      text: body.replace(/\r\n?/g, "\n").trim(),
      start: num(period?.["start"]),
      end: num(period?.["end"]),
      routeIds: [...new Set(informed.flatMap((entry) => text(entry?.["routeId"]) ?? []))],
      stopIds: [...new Set(informed.flatMap((entry) => text(entry?.["stopId"]) ?? []))],
    });
  }
  return out;
}

/** An alert still matters unless it ended. One that has not started yet is a heads-up and stays. */
export function isCurrent(alert: Alert, nowSeconds: number): boolean {
  return alert.end === undefined || alert.end >= nowSeconds;
}
