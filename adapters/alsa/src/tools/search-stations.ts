import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION } from "../ids.js";
import { matchStations } from "../parse.js";
import type { Station } from "../shapes.js";
import type { AlsaSession } from "../session.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const searchStationsInput = z.object({
  query: z.string().trim().min(1).describe("Part of a station or city name, any case and accents: 'santander', 'madrid', 'barajas'"),
  originId: z
    .string()
    .trim()
    .regex(/^\d{1,8}$/, "An id is 1 to 8 digits")
    .optional()
    .describe("An origin id from an earlier result. Give it to list only the destinations reachable from that origin"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most stations to return, at most ${MAX_LIMIT}`),
});

export function shapeStation(station: Station) {
  return {
    id: station.id,
    name: station.name,
    province: station.province,
    // A group such as "Madrid (all stops)" can be searched as a whole by its own id, or by one of its stops.
    ...(station.stops.length === 0 ? {} : { stops: station.stops.map((stop) => ({ id: stop.id, name: stop.name, province: stop.province })) }),
  };
}

export const searchStationsTool = defineTool<AlsaSession, typeof searchStationsInput>({
  name: "search_stations",
  description:
    "Find ALSA bus stations and cities by name: id, name, province and, for a city with several stops, the stops. Without originId it searches every origin; " +
    "with an originId it searches only the destinations reachable from that origin. Use the ids with alsa_search_journeys. " +
    "Needs no account, but runs inside a real browser that must be configured. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Busca estaciones y ciudades de ALSA por nombre: id, nombre, provincia y, en una ciudad con varias paradas, las paradas. Sin originId busca entre todos los orígenes; " +
      "con originId busca solo entre los destinos alcanzables desde ese origen. Usa los ids con alsa_search_journeys. " +
      "No necesita cuenta, pero se ejecuta en un navegador real que debe estar configurado. " +
      "Datos: ALSA (alsa.es), tal como los ve un visitante sin cuenta.",
  },
  input: searchStationsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const found = matchStations(await session.stations(input.originId), input.query);
    return {
      attribution: ATTRIBUTION,
      total: found.length,
      stations: found.slice(0, input.limit).map(shapeStation),
    };
  },
});
