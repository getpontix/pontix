import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION } from "../ids.js";
import { matchStations } from "../parse.js";
import type { Station } from "../shapes.js";
import type { IryoSession } from "../session.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const searchStationsInput = z.object({
  query: z.string().trim().min(1).describe("Part of a station or city name, any case and accents: 'barcelona', 'atocha', 'malaga'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most stations to return, at most ${MAX_LIMIT}`),
});

/** One station, with the names of the stations a "all stations" group stands for. */
export function shapeStation(station: Station, all: readonly Station[]) {
  const children = station.children.map((id) => ({ id, name: all.find((candidate) => candidate.id === id)?.name ?? id }));
  return {
    id: station.id,
    name: station.name,
    city: station.city,
    ...(children.length === 0 ? {} : { stations: children }),
  };
}

export const searchStationsTool = defineTool<IryoSession, typeof searchStationsInput>({
  name: "search_stations",
  description:
    "Find iryo train stations by name or city: id (iryo's station code), name, city and, for a 'all stations' group such as Madrid, the stations it covers. " +
    "Use the ids with iryo_search_journeys. Needs no account, but runs inside a real browser that must be configured, " +
    "and the first call may ask the owner to confirm they are human in the Pontix panel (the call then fails with human_check_required until they do). " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Busca estaciones de tren de iryo por nombre o ciudad: id (el código de estación de iryo), nombre, ciudad y, en un grupo 'todas las estaciones' como Madrid, las estaciones que cubre. " +
      "Usa los ids con iryo_search_journeys. No necesita cuenta, pero se ejecuta en un navegador real que debe estar configurado, " +
      "y la primera llamada puede pedir al propietario que confirme que es una persona en el panel de Pontix (hasta entonces la llamada falla con human_check_required). " +
      "Datos: iryo (iryo.eu), tal como los ve un visitante sin cuenta.",
  },
  input: searchStationsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const all = await session.stations();
    const found = matchStations(all, input.query);
    return {
      attribution: ATTRIBUTION,
      total: found.length,
      stations: found.slice(0, input.limit).map((station) => shapeStation(station, all)),
    };
  },
});
