import { defineTool, z } from "@pontix/core/adapter";
import type { Gtfs } from "../gtfs.js";
import { ATTRIBUTION } from "../ids.js";
import {
  parseTripUpdates,
  parseVehiclePositions,
  type TripUpdate,
  type VehiclePosition,
} from "../realtime.js";
import type { RenfeSession } from "../session.js";

/** A train this many seconds off its schedule, or less, is on time. */
const ON_TIME_S = 60;
/** More than a few matches for a train number is a sign the number was too short to mean anything. */
const MAX_TRAINS = 5;
const MIN_PREFIX = 4;
const MAX_NEXT_STOPS = 6;

export const trainStatusInput = z.object({
  tripId: z
    .string()
    .trim()
    .min(1)
    .describe(
      "The trip to look up: the tripId from renfe_search_trips (e.g. '0331012026-12-08'), or just the train number ('03310') to match every day's trip of that train",
    ),
});

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function iso(seconds: number | undefined): string | null {
  return seconds === undefined ? null : new Date(seconds * 1000).toISOString();
}

function minutes(delaySeconds: number | undefined): number | null {
  return delaySeconds === undefined ? null : Math.round(delaySeconds / 60);
}

function describeDelay(delaySeconds: number | undefined): "on time" | "late" | "early" | "unknown" {
  if (delaySeconds === undefined) return "unknown";
  if (Math.abs(delaySeconds) <= ON_TIME_S) return "on time";
  return delaySeconds > 0 ? "late" : "early";
}

export interface TrainStatusSources {
  readonly updates: readonly TripUpdate[];
  readonly positions: readonly VehiclePosition[];
  readonly feedTimestamp: number | undefined;
  readonly timetable: Gtfs | undefined;
  /** Trip feeds that could not be used, by name. */
  readonly unavailableFeeds?: readonly string[];
}

export function describeTrains(tripId: string, sources: TrainStatusSources) {
  const exact = sources.updates.filter((update) => update.tripId === tripId);
  const matches =
    exact.length > 0 || tripId.length < MIN_PREFIX
      ? exact
      : sources.updates.filter((update) => update.tripId.startsWith(tripId));
  const { timetable } = sources;

  const stopName = (stopId: string | undefined): string | null =>
    stopId === undefined ? null : (timetable?.stops.get(stopId)?.name ?? null);

  const truncated = matches.length > MAX_TRAINS;
  const unavailable = sources.unavailableFeeds ?? [];

  const trains = matches.slice(0, MAX_TRAINS).map((update) => {
    const trip = timetable?.trips.get(update.tripId);
    const calls = timetable?.stopTimes.get(update.tripId);
    const finalStop = calls === undefined ? undefined : calls[calls.length - 1];
    const position = sources.positions.find((candidate) => candidate.tripId === update.tripId);
    const overall = update.delay ?? update.stops.find((stop) => stop.delay !== undefined)?.delay;

    return {
      tripId: update.tripId,
      trainNumber: trip?.shortName || null,
      service: (trip === undefined ? undefined : timetable?.routes.get(trip.routeId)) || null,
      headingTo: stopName(finalStop?.stopId),
      status: describeDelay(overall),
      delayMinutes: minutes(overall),
      nextStops: update.stops.slice(0, MAX_NEXT_STOPS).map((stop) => ({
        stopId: stop.stopId,
        stopName: stopName(stop.stopId),
        expectedAt: stop.time === undefined ? null : clock.format(new Date(stop.time * 1000)),
        delayMinutes: minutes(stop.delay),
      })),
      position:
        position === undefined
          ? null
          : {
              latitude: position.latitude,
              longitude: position.longitude,
              status: position.status ?? null,
              stopId: position.stopId ?? null,
              stopName: stopName(position.stopId),
              reportedAt: iso(position.time),
            },
    };
  });

  return {
    attribution: ATTRIBUTION,
    found: trains.length > 0,
    feedUpdatedAt: iso(sources.feedTimestamp),
    total: matches.length,
    truncated,
    trains,
    ...(trains.length === 0 || truncated || unavailable.length > 0
      ? {
          note: [
            trains.length === 0
              ? "Renfe publishes real-time data only for trains that are running or about to leave, so a train on another day, " +
                "or one that has already arrived, is not in it. Use the tripId from renfe_search_trips, or the train number."
              : undefined,
            truncated
              ? `${matches.length} trips match; only the first ${MAX_TRAINS} are shown. Use a full tripId from renfe_search_trips to see one.`
              : undefined,
            unavailable.length > 0
              ? `The ${unavailable.join(" and ")} feed could not be read, so trains only in it are missing from this answer.`
              : undefined,
          ]
            .filter((line) => line !== undefined)
            .join(" "),
        }
      : {}),
  };
}

export const trainStatusTool = defineTool<RenfeSession, typeof trainStatusInput>({
  name: "train_status",
  description:
    "Real-time status of one Renfe train from Renfe's open GTFS-RT feeds: whether it is on time, late or early, " +
    "the delay in minutes, the expected times at its next stops and, when Renfe publishes it, its position. " +
    "tripId is the one renfe_search_trips returns, or a train number to match that train's trips. " +
    "Only trains running now or about to leave are in the feeds; otherwise found is false. " +
    "Times are local, HH:MM. Position is published for Cercanías trains but not usually for long-distance ones. " +
    "Data: Renfe (CC BY 4.0).",
  descriptions: {
    es:
      "Estado en tiempo real de un tren de Renfe según los feeds abiertos GTFS-RT de Renfe: si va puntual, con retraso o adelantado, " +
      "el retraso en minutos, las horas previstas en sus próximas paradas y, cuando Renfe lo publica, su posición. " +
      "tripId es el que devuelve renfe_search_trips, o un número de tren para buscar los viajes de ese tren. " +
      "Solo están los trenes que circulan ahora o van a salir; si no, found es false. " +
      "Las horas son locales, HH:MM. La posición se publica para Cercanías, pero normalmente no para larga distancia. " +
      "Datos: Renfe (CC BY 4.0).",
  },
  input: trainStatusInput,
  readOnly: true,
  cacheTtlMs: 30_000,
  async execute(session, input) {
    const [regular, longDistance, vehicles] = await Promise.allSettled([
      session.feed("trip_updates"),
      session.feed("trip_updates_LD"),
      session.feed("vehicle_positions"),
    ]);

    const updates: TripUpdate[] = [];
    let feedTimestamp: number | undefined;
    const unavailableFeeds: string[] = [];
    let firstFailure: unknown = regular.status === "rejected" ? regular.reason : undefined;
    for (const [feed, name] of [
      [regular, "trip_updates"],
      [longDistance, "trip_updates_LD"],
    ] as const) {
      if (feed.status !== "fulfilled") {
        unavailableFeeds.push(name);
        continue;
      }
      try {
        const parsed = parseTripUpdates(feed.value, name);
        updates.push(...parsed.updates);
        feedTimestamp = Math.max(feedTimestamp ?? 0, parsed.timestamp ?? 0) || undefined;
      } catch (error) {
        // Loaded but malformed is as partial as unreachable.
        unavailableFeeds.push(name);
        firstFailure ??= error;
      }
    }
    if (unavailableFeeds.length === 2) throw firstFailure;

    let positions: VehiclePosition[] = [];
    if (vehicles.status === "fulfilled") {
      try {
        positions = parseVehiclePositions(vehicles.value);
      } catch {
        // Position is a bonus; a malformed positions feed does not spoil the delay.
      }
    }

    // Names and the service come from the timetable, but only a train that was
    // found is worth the download, and a timetable that is down is no reason to
    // withhold the delay.
    const wanted = describeTrains(input.tripId, { updates, positions, feedTimestamp, timetable: undefined, unavailableFeeds });
    if (!wanted.found) return wanted;
    const timetable = await session.timetable().catch(() => undefined);
    return describeTrains(input.tripId, { updates, positions, feedTimestamp, timetable, unavailableFeeds });
  },
});
