import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID, ATTRIBUTION } from "../ids.js";
import type { Search } from "../shapes.js";
import type { AlsaSession } from "../session.js";

const MAX_ADULTS = 8;

const stationId = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,8}$/, "An id is 1 to 8 digits")
    .describe(what);

/** The search every tool that works on one date and one pair of stations takes. */
export const searchFields = {
  originId: stationId("The origin id from alsa_search_stations (a city's group id covers all its stops)"),
  destinationId: stationId("The destination id from alsa_search_stations with originId"),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .describe("The day of travel, YYYY-MM-DD, in Spain"),
  adults: z.number().int().min(1).max(MAX_ADULTS).default(1).describe(`Adult passengers, 1 to ${MAX_ADULTS}. Default 1`),
};

/** A real calendar date, or `invalid_input`. A date that has passed is the site's to refuse. */
export function checkDate(date: string): void {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new PontixError("invalid_input", `"${date}" is not a real date; use YYYY-MM-DD`, { adapterId: ADAPTER_ID });
  }
}

export function toSearch(input: { originId: string; destinationId: string; date: string; adults: number }): Search {
  checkDate(input.date);
  return { originId: input.originId, destinationId: input.destinationId, date: input.date, adults: input.adults };
}

export const searchJourneysInput = z.object(searchFields);

export const searchJourneysTool = defineTool<AlsaSession, typeof searchJourneysInput>({
  name: "search_journeys",
  description:
    "List the ALSA bus journeys between two stations on one date, one way: for each, the journey index, departure and arrival (local Spanish time), " +
    "line and service type, transfers, duration in minutes, whether it is a night bus, whether it has wifi, whether it can be booked, and every fare " +
    "(name, what it allows, price in euros) with the cheapest price. Take the ids from alsa_search_stations. The journey index is what " +
    "alsa_get_fare_packages needs. Needs no account, but runs inside a real browser that must be configured. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lista los autobuses de ALSA entre dos estaciones en una fecha, solo ida: de cada uno, el índice del viaje, salida y llegada (hora local de España), " +
      "línea y tipo de servicio, trasbordos, duración en minutos, si es nocturno, si tiene wifi, si se puede reservar y cada tarifa " +
      "(nombre, qué permite, precio en euros) con el precio más bajo. Toma los ids de alsa_search_stations. El índice del viaje es lo que " +
      "necesita alsa_get_fare_packages. No necesita cuenta, pero se ejecuta en un navegador real que debe estar configurado. " +
      "Datos: ALSA (alsa.es), tal como los ve un visitante sin cuenta.",
  },
  input: searchJourneysInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const search = toSearch(input);
    const journeys = await session.journeys(search);
    const prices = journeys.map((journey) => journey.cheapestEur).filter((price): price is number => price !== null);
    return {
      attribution: ATTRIBUTION,
      date: search.date,
      adults: search.adults,
      total: journeys.length,
      cheapestEur: prices.length === 0 ? null : Math.min(...prices),
      journeys,
    };
  },
});
