import { applyMapper, PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import { productList, provinceList, stationList, type Product, type Province, type Station } from "./shapes.js";

/** For comparing names: no case, no accents, one space between words. */
export function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The column header the full list puts before each product's name. The names
 * that follow grow with the Ministry's product list, so they are read here
 * rather than listed in `mappers.json`.
 */
const PRICE_COLUMN_PREFIX = "Precio ";

export interface StationPrice {
  /** The column's own wording, such as `Gasoleo A` or `Gasolina 95 E5`. */
  readonly product: string;
  readonly price: number;
}

/** A station with every price it reports. Only the full list has them. */
export interface FullStation extends Station {
  readonly prices: readonly StationPrice[];
}

export interface PriceList<T> {
  /** When the Ministry took the prices, as an ISO-8601 UTC instant; null if it could not be read. */
  readonly updatedAt: string | null;
  readonly stations: readonly T[];
}

export function toProducts(payload: unknown): Product[] {
  return productList.parse(applyMapper(MAPPERS, "productList", payload, ADAPTER_ID)).products;
}

export function toProvinces(payload: unknown): Province[] {
  return provinceList.parse(applyMapper(MAPPERS, "provinceList", payload, ADAPTER_ID)).provinces;
}

/** `ResultadoConsulta` is `OK` when the query worked; anything else is the service saying it could not answer. */
function checked(payload: unknown) {
  const list = stationList.parse(applyMapper(MAPPERS, "stationList", payload, ADAPTER_ID));
  if (list.result !== "OK") {
    throw new PontixError("upstream_unavailable", `The fuel price service answered "${list.result}" instead of OK. Try again later.`, {
      adapterId: ADAPTER_ID,
    });
  }
  return list;
}

/** A per-product list: each station carries its one `price`. */
export function toPriceList(payload: unknown): PriceList<Station> {
  const list = checked(payload);
  return { updatedAt: madridToInstant(list.fecha), stations: list.stations };
}

/** The raw rows of an envelope, found where the mapper says they are. */
function rawRows(payload: unknown): readonly unknown[] {
  if (Array.isArray(payload)) return payload;
  const mapper = MAPPERS["stationList"];
  if (mapper?.kind === "page" && typeof payload === "object" && payload !== null) {
    for (const key of mapper.rows.from) {
      const rows = (payload as Record<string, unknown>)[key];
      if (Array.isArray(rows)) return rows;
    }
  }
  return [];
}

/** Every `Precio <product>` column that has a value, in the column order the service wrote them. */
export function readPrices(row: unknown): StationPrice[] {
  if (typeof row !== "object" || row === null) return [];
  const prices: StationPrice[] = [];
  for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
    if (!key.startsWith(PRICE_COLUMN_PREFIX) || typeof value !== "string") continue;
    const price = parseDecimal(value);
    if (price !== null) prices.push({ product: key.slice(PRICE_COLUMN_PREFIX.length), price });
  }
  return prices;
}

/**
 * The full list: every product's price on every station. Each station is paired
 * with its raw row by station id, never by position, so a row the mapper skips
 * cannot shift a neighbour's prices onto it.
 */
export function toFullList(payload: unknown): PriceList<FullStation> {
  const list = checked(payload);
  const rowsById = new Map<string, unknown>();
  for (const row of rawRows(payload)) {
    const id = rawStationId(row);
    if (id !== undefined && !rowsById.has(id)) rowsById.set(id, row);
  }
  return {
    updatedAt: madridToInstant(list.fecha),
    stations: list.stations.map((station) => ({ ...station, prices: readPrices(rowsById.get(station.id)) })),
  };
}

/** A raw row's station id, read from the keys `mappers.json` names for it. */
function rawStationId(row: unknown): string | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const mapper = MAPPERS["station"];
  const keys = mapper?.kind === "object" ? (mapper.fields["id"]?.from ?? []) : [];
  for (const key of keys) {
    const value = (row as Record<string, unknown>)[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number") return String(value);
  }
  return undefined;
}

/** A decimal written with a comma (`1,599`); an empty string is a product that is not sold. */
export function parseDecimal(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

const MADRID = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Madrid",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** How far Madrid's wall clock is ahead of UTC at an instant, in milliseconds. */
function madridOffsetMs(instant: number): number {
  const parts = Object.fromEntries(MADRID.formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)]));
  const asUtc = Date.UTC(parts["year"] ?? 0, (parts["month"] ?? 1) - 1, parts["day"] ?? 1, parts["hour"] ?? 0, parts["minute"] ?? 0, parts["second"] ?? 0);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * `10/12/2026 18:03:43` in Madrid time, as an ISO-8601 UTC instant. Null when it
 * is not in that form: the time is useful, and no reason to fail a search over it.
 */
export function madridToInstant(fecha: string | null): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(fecha ?? "");
  if (match === null) return null;
  const [, day, month, year, hour, minute, second] = match.map(Number) as [number, number, number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (Number.isNaN(wall)) return null;
  // Two passes: the offset depends on the instant, which depends on the offset. They settle
  // except for the hour that does not exist when the clocks go forward.
  const first = wall - madridOffsetMs(wall);
  return new Date(wall - madridOffsetMs(first)).toISOString();
}

/** Great-circle distance in kilometres, rounded to 100 m, for display. */
export function distanceKm(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  return toTenthKm(greatCircleKm(fromLat, fromLon, toLat, toLon));
}

/** Kilometres rounded to 100 m. */
export function toTenthKm(km: number): number {
  return Math.round(km * 10) / 10;
}

/** Great-circle distance in kilometres, unrounded: what a radius is compared with. */
export function greatCircleKm(fromLat: number, fromLon: number, toLat: number, toLon: number): number {
  const rad = Math.PI / 180;
  const dLat = (toLat - fromLat) * rad;
  const dLon = (toLon - fromLon) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(fromLat * rad) * Math.cos(toLat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}
