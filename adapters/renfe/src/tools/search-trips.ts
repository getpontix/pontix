import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { compactDate, findTrips, formatClock, type Gtfs } from "../gtfs.js";
import { ADAPTER_ID, ATTRIBUTION } from "../ids.js";
import type { RenfeSession } from "../session.js";
import { resolveStations } from "../stations.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

export const searchTripsInput = z.object({
  origin: z
    .string()
    .trim()
    .min(1)
    .describe("Where the journey starts: a station id or a name ('Madrid' covers every Madrid station; 'Madrid-Puerta de Atocha' one)"),
  destination: z.string().trim().min(1).describe("Where it ends, the same way as origin"),
  date: z.string().trim().describe("The day of travel, YYYY-MM-DD, in Spain"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most trips to return, at most ${MAX_LIMIT}`),
});

function minutes(from: number, to: number): number {
  return Math.round((to - from) / 60);
}

export function searchTrips(gtfs: Gtfs, input: z.infer<typeof searchTripsInput>) {
  const date = compactDate(input.date);
  if (date === null) {
    throw new PontixError("invalid_input", `"${input.date}" is not a date; use YYYY-MM-DD`, { adapterId: ADAPTER_ID });
  }
  const origins = resolveStations(gtfs, input.origin, "origin");
  const destinations = resolveStations(gtfs, input.destination, "destination");

  const options = findTrips(gtfs, origins, destinations, date);
  const covered = gtfs.firstDay !== "" && date >= gtfs.firstDay && date <= gtfs.lastDay;
  const note =
    options.length > 0
      ? undefined
      : covered
        ? "No train in Renfe's open timetable runs between these stations on that day. Renfe's open data covers long-distance, high-speed and medium-distance trains, not Cercanías."
        : `That day is outside Renfe's published timetable, which runs from ${gtfs.firstDay} to ${gtfs.lastDay}.`;

  return {
    attribution: ATTRIBUTION,
    date: input.date,
    origin: origins.map((stop) => stop.name),
    destination: destinations.map((stop) => stop.name),
    total: options.length,
    trips: options.slice(0, input.limit).map((option) => ({
      // The id renfe_train_status takes.
      tripId: option.trip.id,
      trainNumber: option.trip.shortName === "" ? null : option.trip.shortName,
      service: gtfs.routes.get(option.trip.routeId) || null,
      from: { id: option.origin.id, name: option.origin.name, departs: formatClock(option.departure) },
      to: { id: option.destination.id, name: option.destination.name, arrives: formatClock(option.arrival) },
      durationMinutes: minutes(option.departure, option.arrival),
      // Where the train ends up, which is what the platform board says.
      headingTo: option.finalStop?.name ?? null,
    })),
    ...(note === undefined ? {} : { note }),
  };
}

export const searchTripsTool = defineTool<RenfeSession, typeof searchTripsInput>({
  name: "search_trips",
  description:
    "List the Renfe trains that run on a date from one station to another, earliest first, from Renfe's open timetable " +
    "(long-distance, high-speed AVE/Avlo and medium-distance; not Cercanías). " +
    "origin and destination take a station id or a name; a city name such as 'Madrid' covers all its stations, and the result says which were used. " +
    "Each trip has tripId (for renfe_train_status), trainNumber, service, departure and arrival with station, durationMinutes and headingTo. " +
    "Times are local, HH:MM; '(+1d)' marks an arrival after midnight. " +
    "Scheduled times only, with no fares or seat availability, and a train that left the evening before and runs past midnight is not listed under the next day. " +
    "Data: Renfe (CC BY 4.0).",
  descriptions: {
    es:
      "Lista los trenes de Renfe que circulan un día de una estación a otra, del más temprano al más tardío, según el horario abierto de Renfe " +
      "(larga distancia, alta velocidad AVE/Avlo y media distancia; no Cercanías). " +
      "origin y destination aceptan el id o el nombre de una estación; un nombre de ciudad como 'Madrid' abarca todas sus estaciones, y el resultado indica cuáles se usaron. " +
      "Cada viaje trae tripId (para renfe_train_status), trainNumber, service, salida y llegada con su estación, durationMinutes y headingTo. " +
      "Las horas son locales, HH:MM; '(+1d)' indica una llegada pasada la medianoche. " +
      "Solo horarios previstos, sin precios ni plazas libres, y un tren que salió la tarde anterior y circula pasada la medianoche no aparece en el día siguiente. " +
      "Datos: Renfe (CC BY 4.0).",
  },
  input: searchTripsInput,
  readOnly: true,
  cacheTtlMs: 600_000,
  async execute(session, input) {
    return searchTrips(await session.timetable(), input);
  },
});
