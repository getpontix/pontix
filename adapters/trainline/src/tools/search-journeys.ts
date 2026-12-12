import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID, ATTRIBUTION } from "../ids.js";
import type { Search } from "../shapes.js";
import type { TrainlineSession } from "../session.js";

const MAX_ADULTS = 8;
const URN_PREFIX = "urn:trainline:generic:loc:";

/** The location id as `trainline_search_stations` returns it, or just its number: both end as the urn. */
const locationId = (what: string) =>
  z
    .string()
    .trim()
    .regex(/^(urn:trainline:generic:loc:)?\d{1,10}$/, "A place id is a Trainline urn such as urn:trainline:generic:loc:6663, or its number, as trainline_search_stations returns")
    .transform((id) => (id.startsWith(URN_PREFIX) ? id : `${URN_PREFIX}${id}`))
    .describe(what);

export const searchJourneysInput = z.object({
  originId: locationId("The origin id from trainline_search_stations: the urn, or its number (a city covers all its stations)"),
  destinationId: locationId("The destination id from trainline_search_stations: the urn, or its number"),
  date: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .describe("The day of travel, YYYY-MM-DD, in Spain"),
  time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, 24 hours")
    .default("00:00")
    .describe("The earliest departure, HH:MM, 24 hours. Default 00:00, the whole day from the start"),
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

export const searchJourneysTool = defineTool<TrainlineSession, typeof searchJourneysInput>({
  name: "search_journeys",
  description:
    "Compare the train journeys between two places on one date, one way, across Renfe, iryo, Ouigo and the other carriers Trainline sells: for each, its index, " +
    "departure and arrival (local Spanish date and time), origin and destination station, carriers, train numbers, changes, duration in minutes, " +
    "whether it can be booked, and every fare (name, price in euros, cheapest first) with the cheapest price; fareTypes says once what each fare includes. " +
    "Take the ids from trainline_search_stations. Needs no account. Prices are Trainline's, so they may differ from the carrier's own site, " +
    "and Trainline may add a booking fee at checkout. Runs inside the real browser, which must be configured, " +
    "and the call may ask the owner to confirm they are human in the Pontix panel (it then fails with human_check_required until they do). " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Compara los trenes entre dos lugares en una fecha, solo ida, entre Renfe, iryo, Ouigo y las demás compañías que vende Trainline: de cada uno, su índice, " +
      "salida y llegada (fecha y hora local de España), estación de origen y de destino, compañías, números de tren, cambios, duración en minutos, " +
      "si se puede reservar y cada tarifa (nombre, precio en euros, de más barata a más cara) con el precio más bajo; fareTypes explica una vez qué incluye cada tarifa. " +
      "Toma los ids de trainline_search_stations. No necesita cuenta. Los precios son los de Trainline, así que pueden diferir de la web de la compañía, " +
      "y Trainline puede añadir una comisión de gestión al pagar. Se ejecuta en el navegador real, que debe estar configurado, " +
      "y la llamada puede pedir al propietario que confirme que es una persona en el panel de Pontix (hasta entonces falla con human_check_required). " +
      "Datos: Trainline (thetrainline.com), tal como los ve un visitante sin cuenta.",
  },
  input: searchJourneysInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    checkDate(input.date);
    const search: Search = { originId: input.originId, destinationId: input.destinationId, date: input.date, time: input.time, adults: input.adults };
    const { journeys, fareTypes } = await session.journeys(search);
    const prices = journeys.map((journey) => journey.cheapestEur).filter((price): price is number => price !== null);
    return {
      attribution: ATTRIBUTION,
      date: search.date,
      time: search.time,
      adults: search.adults,
      total: journeys.length,
      cheapestEur: prices.length === 0 ? null : Math.min(...prices),
      journeys,
      fareTypes,
    };
  },
});
