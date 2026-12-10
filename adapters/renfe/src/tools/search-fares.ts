import { defineTool, PontixError, z } from "@pontix/core/adapter";
import type { Journey } from "../fares.js";
import { compactDate, fold, type Gtfs } from "../gtfs.js";
import { ADAPTER_ID, FARES_ATTRIBUTION } from "../ids.js";
import type { SalesPlace } from "../sales-site.js";
import type { RenfeSession } from "../session.js";
import { resolveStations } from "../stations.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * Cities the sales site searches as a whole, by the name that means all their stations.
 * Only codes seen in a real search are here (`MADRI`, 2026-12-10); any other city is searched
 * station by station, so a code is never guessed.
 */
const CITY_CODES: Readonly<Record<string, SalesPlace>> = {
  madrid: { code: "MADRI", name: "MADRID", city: true },
};

export const searchFaresInput = z.object({
  origin: z
    .string()
    .trim()
    .min(1)
    .describe("Where the journey starts: a station id or a station name ('Santander', 'Madrid-Chamartin'). 'Madrid' alone searches all its stations"),
  destination: z.string().trim().min(1).describe("Where it ends, the same way as origin"),
  date: z.string().trim().describe("The day of travel, YYYY-MM-DD, in Spain; today or later"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most journeys to return, at most ${MAX_LIMIT}`),
});

type Input = z.infer<typeof searchFaresInput>;

/** The day it is in Spain, as YYYY-MM-DD. */
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** One station or city the sales site can search, or `invalid_input` saying how to name it. */
export function salesPlace(gtfs: Gtfs, query: string, role: string): SalesPlace {
  const city = CITY_CODES[fold(query)];
  if (city !== undefined && !gtfs.stops.has(query.trim())) return city;

  const stations = resolveStations(gtfs, query, role);
  if (stations.length > 1) {
    const shown = stations.slice(0, 8).map((stop) => `${stop.name} (${stop.id})`);
    throw new PontixError(
      "invalid_input",
      `${role} "${query}" matches ${stations.length} stations: ${shown.join(", ")}${stations.length > 8 ? ", ..." : ""}. ` +
        `Fares are searched for one station at a time: pass the id or the full name of one.`,
      { adapterId: ADAPTER_ID },
    );
  }
  const [station] = stations as [(typeof stations)[number]];
  return { code: station.id, name: station.name.toUpperCase(), city: false };
}

export function checkDate(date: string): string {
  if (compactDate(date) === null) {
    throw new PontixError("invalid_input", `"${date}" is not a date; use YYYY-MM-DD`, { adapterId: ADAPTER_ID });
  }
  if (date < today()) {
    throw new PontixError("invalid_input", `${date} has passed; fares are for today or a later day`, { adapterId: ADAPTER_ID });
  }
  return date;
}

function shape(journey: Journey) {
  return {
    departs: journey.departs,
    arrives: journey.arrives,
    durationMinutes: journey.durationMinutes,
    direct: journey.direct,
    trainTypes: journey.trainTypes,
    ...(journey.transferMinutes === null ? {} : { transferMinutes: journey.transferMinutes }),
    available: journey.available,
    cheapestEur: journey.cheapestEur,
    fares: journey.fares.map((fare) => ({ name: fare.name, priceEur: fare.priceEur, conditions: fare.conditions })),
  };
}

export async function searchFares(session: RenfeSession, input: Input) {
  const date = checkDate(input.date);
  const gtfs = await session.timetable();
  const origin = salesPlace(gtfs, input.origin, "origin");
  const destination = salesPlace(gtfs, input.destination, "destination");
  if (origin.code === destination.code) {
    throw new PontixError("invalid_input", "origin and destination are the same place", { adapterId: ADAPTER_ID });
  }

  const found = await session.fares({ origin, destination, date });
  const sellable = found.journeys.filter((journey) => journey.available).length;
  const note =
    found.journeys.length === 0
      ? "Renfe's sales site lists no train for this day between these stations. It may be beyond the booking window, or no service runs."
      : sellable === 0
        ? "Every train listed is sold out or has no fare on sale."
        : undefined;

  return {
    attribution: FARES_ATTRIBUTION,
    date: input.date,
    origin: found.from ?? origin.name,
    destination: found.to ?? destination.name,
    currency: "EUR",
    total: found.journeys.length,
    journeys: found.journeys.slice(0, input.limit).map(shape),
    ...(note === undefined ? {} : { note }),
  };
}

export const searchFaresTool = defineTool<RenfeSession, typeof searchFaresInput>({
  name: "search_fares",
  description:
    "List the Renfe trains on a date from one station to another with their prices, earliest first, from Renfe's sales site " +
    "(one adult, one way; no account, nothing is bought). " +
    "origin and destination take a station id or a name from renfe_search_stations; 'Madrid' alone searches all Madrid stations, any other city must be one station. " +
    "Each journey has departs, arrives, durationMinutes, direct, trainTypes (AVE, Alvia, Regional...; two for a connection), available, cheapestEur and fares: " +
    "each fare has a name (Básico, Elige, Prémium...), priceEur and conditions (changes, refunds, luggage). Prices are in euros. " +
    "Fares change with demand, so they are a snapshot. Renfe may put its site behind a waiting queue; the tool then says so and does not wait in it. " +
    "Data: Renfe sales site (not the open data).",
  descriptions: {
    es:
      "Lista los trenes de Renfe de un día de una estación a otra con sus precios, del más temprano al más tardío, según la web de venta de Renfe " +
      "(un adulto, solo ida; sin cuenta y sin comprar nada). " +
      "origin y destination aceptan el id o el nombre de una estación de renfe_search_stations; 'Madrid' a secas busca en todas las estaciones de Madrid, cualquier otra ciudad debe ser una estación. " +
      "Cada viaje trae departs, arrives, durationMinutes, direct, trainTypes (AVE, Alvia, Regional...; dos si hay transbordo), available, cheapestEur y fares: " +
      "cada tarifa tiene name (Básico, Elige, Prémium...), priceEur y conditions (cambios, devoluciones, equipaje). Los precios son en euros. " +
      "Los precios cambian con la demanda, así que son una foto del momento. Renfe puede poner su web en una cola de espera; entonces la herramienta lo dice y no espera en ella. " +
      "Datos: web de venta de Renfe (no los datos abiertos).",
  },
  input: searchFaresInput,
  readOnly: true,
  // A few minutes: prices move, and each call is a five-request session on Renfe's sales site.
  cacheTtlMs: 300_000,
  async execute(session, input) {
    return await searchFares(session, input);
  },
});
