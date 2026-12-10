import { PontixError } from "@pontix/core/adapter";
import type { DwrValue } from "./dwr.js";
import { ADAPTER_ID } from "./ids.js";

/** One fare of a journey: a ticket class and what it costs for one adult, one way. */
export interface Fare {
  /** Renfe's name for it: Básico, Elige, Elige Confort, Prémium, Adulto ida... */
  readonly name: string;
  readonly priceEur: number;
  /** What the fare allows, in Renfe's words: changes, refunds, luggage. */
  readonly conditions: readonly string[];
}

export interface Journey {
  readonly departs: string;
  readonly arrives: string;
  readonly durationMinutes: number | null;
  /** `false` when the journey changes train. */
  readonly direct: boolean;
  /** Renfe's product names, in order: `["AVE"]`, or `["Regional", "AVE"]` for a connection. */
  readonly trainTypes: readonly string[];
  /** The wait between the two trains of a connection, or `null`. */
  readonly transferMinutes: number | null;
  /** `false` when it is sold out or has no price. */
  readonly available: boolean;
  /** The cheapest fare, or `null` when there is none to buy. */
  readonly cheapestEur: number | null;
  readonly fares: readonly Fare[];
}

export interface FareSearchResult {
  readonly from: string | null;
  readonly to: string | null;
  readonly journeys: readonly Journey[];
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  euro: "€",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Oacute: "Ó",
  Uacute: "Ú",
  ntilde: "ñ",
  Ntilde: "Ñ",
  uuml: "ü",
  iexcl: "¡",
  iquest: "¿",
  ordm: "º",
  ordf: "ª",
};

/**
 * Renfe's texts carry HTML: `&#128;` for the euro sign, `&eacute;` and the like, sometimes a tag.
 * Numeric entities sometimes come without their `;` (`10 &#128`), which HTML also accepts.
 */
export function decodeHtml(text: string): string {
  return text
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:#(\d{1,6});?|#[xX]([0-9a-fA-F]{1,6});?|([A-Za-z]+);)/g, (whole, dec?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
      const code = dec !== undefined ? Number(dec) : Number.parseInt(hex as string, 16);
      // 128 is how Renfe writes the euro sign: the Windows-1252 position, not the Unicode one.
      if (code === 128) return "€";
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** `"40,05"` as 40.05, `"1.234,5"` as 1234.5, or `null` when it is not a price. */
export function parsePrice(raw: DwrValue | undefined): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/\s*€$/, "");
  if (!/^\d{1,3}(?:\.\d{3})*(?:,\d+)?$|^\d+(?:,\d+)?$/.test(text)) return null;
  const value = Number(text.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

type Obj = { [key: string]: DwrValue };

function isObject(value: DwrValue | undefined): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: DwrValue | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function minutesOf(value: DwrValue | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function mapFare(raw: DwrValue): Fare | null {
  if (!isObject(raw)) return null;
  const priceEur = parsePrice(raw["precioTarifa"]);
  if (priceEur === null) return null;
  const conditions = Array.isArray(raw["prestaciones"])
    ? raw["prestaciones"].flatMap((item) => (typeof item === "string" ? [decodeHtml(item)] : [])).filter((item) => item !== "")
    : [];
  return { name: decodeHtml(text(raw["titulo"]) ?? "Fare"), priceEur, conditions };
}

function mapJourney(raw: DwrValue): Journey | null {
  if (!isObject(raw)) return null;
  const departs = text(raw["horaSalida"]);
  const arrives = text(raw["horaLlegada"]);
  if (departs === null || arrives === null) return null;

  const fares = (Array.isArray(raw["tarifasDisponibles"]) ? raw["tarifasDisponibles"] : []).flatMap((item) => {
    const fare = mapFare(item);
    return fare === null ? [] : [fare];
  });
  const cheapestEur = fares.length === 0 ? null : Math.min(...fares.map((fare) => fare.priceEur));
  const trainTypes = [raw["tipoTrenUno"], raw["tipoTrenDos"]].flatMap((item) => {
    const name = text(item);
    return name === null ? [] : [name];
  });
  const transferSeconds = minutesOf(raw["tiempoTrasbordo"]);

  return {
    departs,
    arrives,
    durationMinutes: minutesOf(raw["duracionViajeTotalEnMinutos"]),
    direct: raw["directo"] === true,
    trainTypes,
    transferMinutes: transferSeconds === null || transferSeconds === 0 ? null : Math.round(transferSeconds / 60),
    // A sold-out train still lists its fares in some replies, so the flag decides first.
    available: raw["completo"] !== true && fares.length > 0,
    cheapestEur: raw["completo"] === true ? null : cheapestEur,
    fares: raw["completo"] === true ? [] : fares,
  };
}

/**
 * The journeys in what `trainEnlacesManager.getTrainsList` returned.
 *
 * An empty list is an answer (no train that day); a reply without the list is
 * not, and says the site changed.
 */
export function mapFareSearch(reply: DwrValue): FareSearchResult {
  if (!isObject(reply) || !Array.isArray(reply["listadoTrenes"])) {
    throw new PontixError("upstream_changed", "The Renfe fare reply has no train list", { adapterId: ADAPTER_ID });
  }
  const groups = reply["listadoTrenes"].filter(isObject);
  if (groups.some((group) => group["hayError"] === true)) {
    throw new PontixError("upstream_unavailable", "Renfe's sales site could not search these stations on that day", {
      adapterId: ADAPTER_ID,
    });
  }
  const journeys = groups.flatMap((group) =>
    (Array.isArray(group["listviajeViewEnlaceBean"]) ? group["listviajeViewEnlaceBean"] : []).flatMap((item) => {
      const journey = mapJourney(item);
      return journey === null ? [] : [journey];
    }),
  );
  const first = groups[0];
  return {
    from: first === undefined ? null : text(first["descripcionEstacionOrigen"]),
    to: first === undefined ? null : text(first["descripcionEstacionDestino"]),
    journeys: journeys.sort((a, b) => a.departs.localeCompare(b.departs)),
  };
}
