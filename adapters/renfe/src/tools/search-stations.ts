import { defineTool, z } from "@pontix/core/adapter";
import { findStops, type Gtfs } from "../gtfs.js";
import { ATTRIBUTION } from "../ids.js";
import type { RenfeSession } from "../session.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 30;

export const searchStationsInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .describe("Part of a station name, in any case and with or without accents: 'chamartin', 'sants', 'santa justa'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most stations to return, at most ${MAX_LIMIT}`),
});

export function searchStations(gtfs: Gtfs, input: z.infer<typeof searchStationsInput>) {
  const matches = findStops(gtfs, input.query);
  return {
    attribution: ATTRIBUTION,
    total: matches.length,
    stations: matches.slice(0, input.limit).map((stop) => ({ id: stop.id, name: stop.name })),
  };
}

export const searchStationsTool = defineTool<RenfeSession, typeof searchStationsInput>({
  name: "search_stations",
  description:
    "Search Renfe's long-distance, high-speed (AVE, Avlo) and medium-distance stations by name. " +
    "Case and accents do not matter, and every word of the query must appear in the name. " +
    "Returns each station's id and name, plus the total number of matches. " +
    "Use the id, or the exact name, with renfe_search_trips. Does not cover Cercanías commuter stops. " +
    `Data: Renfe (CC BY 4.0).`,
  descriptions: {
    es:
      "Busca estaciones de larga distancia, alta velocidad (AVE, Avlo) y media distancia de Renfe por nombre. " +
      "No importan mayúsculas ni tildes, y cada palabra de la búsqueda debe aparecer en el nombre. " +
      "Devuelve el id y el nombre de cada estación, y el total de coincidencias. " +
      "Usa el id, o el nombre exacto, con renfe_search_trips. No cubre las paradas de Cercanías. " +
      "Datos: Renfe (CC BY 4.0).",
  },
  input: searchStationsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    return searchStations(await session.timetable(), input);
  },
});
