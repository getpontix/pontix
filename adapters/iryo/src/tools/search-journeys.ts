import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID, ATTRIBUTION } from "../ids.js";
import type { Search } from "../shapes.js";
import type { IryoSession } from "../session.js";

const MAX_ADULTS = 8;

const stationId = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{3,8}$/, "A station id is 3 to 8 letters or digits, as iryo_search_stations returns")
    .transform((id) => id.toUpperCase())
    .describe(what);

export const searchJourneysInput = z.object({
  originId: stationId("The origin id from iryo_search_stations (a city's 'all stations' id covers every station of it)"),
  destinationId: stationId("The destination id from iryo_search_stations"),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .describe("The day of travel, YYYY-MM-DD, in Spain"),
  adults: z.number().int().min(1).max(MAX_ADULTS).default(1).describe(`Adult passengers, 1 to ${MAX_ADULTS}. Default 1`),
});

/** A real calendar date, or `invalid_input`. A date that has passed is the site's to refuse. */
export function checkDate(date: string): void {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new PontixError("invalid_input", `"${date}" is not a real date; use YYYY-MM-DD`, { adapterId: ADAPTER_ID });
  }
}

export const searchJourneysTool = defineTool<IryoSession, typeof searchJourneysInput>({
  name: "search_journeys",
  description:
    "List the iryo train journeys between two stations on one date, one way: for each, its index, departure and arrival (local Spanish date and time), " +
    "origin and destination station, train number, transfers, duration in minutes, whether it can be booked, and every fare (name, price in euros) " +
    "with the cheapest price; fareTypes says once what each fare includes. Take the ids from iryo_search_stations. " +
    "Needs no account, but runs inside a real browser that must be configured, " +
    "and the call may ask the owner to confirm they are human in the Pontix panel (it then fails with human_check_required until they do). " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lista los trenes de iryo entre dos estaciones en una fecha, solo ida: de cada uno, su índice, salida y llegada (fecha y hora local de España), " +
      "estación de origen y de destino, número de tren, trasbordos, duración en minutos, si se puede reservar y cada tarifa (nombre, precio en euros) " +
      "con el precio más bajo; fareTypes explica una vez qué incluye cada tarifa. Toma los ids de iryo_search_stations. " +
      "No necesita cuenta, pero se ejecuta en un navegador real que debe estar configurado, " +
      "y la llamada puede pedir al propietario que confirme que es una persona en el panel de Pontix (hasta entonces falla con human_check_required). " +
      "Datos: iryo (iryo.eu), tal como los ve un visitante sin cuenta.",
  },
  input: searchJourneysInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    checkDate(input.date);
    const search: Search = { originId: input.originId, destinationId: input.destinationId, date: input.date, adults: input.adults };
    const { journeys, fareTypes } = await session.journeys(search);
    const prices = journeys.map((journey) => journey.cheapestEur).filter((price): price is number => price !== null);
    return {
      attribution: ATTRIBUTION,
      date: search.date,
      adults: search.adults,
      total: journeys.length,
      cheapestEur: prices.length === 0 ? null : Math.min(...prices),
      journeys,
      fareTypes,
    };
  },
});
