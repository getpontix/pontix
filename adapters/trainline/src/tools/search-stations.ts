import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION } from "../ids.js";
import type { TrainlineSession } from "../session.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

export const searchStationsInput = z.object({
  query: z.string().trim().min(1).describe("Part of a station or city name, any case and accents: 'madrid', 'atocha', 'malaga'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most places to return, at most ${MAX_LIMIT}`),
});

export const searchStationsTool = defineTool<TrainlineSession, typeof searchStationsInput>({
  name: "search_stations",
  description:
    "Find Trainline places (a city, which stands for all its stations, or one station) by name: id (Trainline's location id, a urn), name, type and country. " +
    "Use the ids with trainline_search_journeys. Needs no account and compares Renfe, iryo, Ouigo and other carriers, " +
    "but runs inside the real browser, which must be configured, and the call may ask the owner to confirm they are human " +
    "in the Pontix panel (it then fails with human_check_required until they do). " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Busca lugares de Trainline (una ciudad, que agrupa todas sus estaciones, o una estación) por nombre: id (el identificador de lugar de Trainline, un urn), nombre, tipo y país. " +
      "Usa los ids con trainline_search_journeys. No necesita cuenta y compara Renfe, iryo, Ouigo y otras compañías, " +
      "pero se ejecuta en el navegador real, que debe estar configurado, y la llamada puede pedir al propietario que confirme que es una persona " +
      "en el panel de Pontix (hasta entonces falla con human_check_required). " +
      "Datos: Trainline (thetrainline.com), tal como los ve un visitante sin cuenta.",
  },
  input: searchStationsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const found = await session.stations(input.query);
    return {
      attribution: ATTRIBUTION,
      total: found.length,
      stations: found.slice(0, input.limit),
    };
  },
});
