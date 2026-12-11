import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "../mappers.js";
import { greatCircleKm, toTenthKm } from "../parse.js";
import { inMunicipality, resolveProvinces } from "../places.js";
import { resolveProduct, unitOf } from "../products.js";
import { ATTRIBUTION, type Product, type Station, type StationHit } from "../shapes.js";
import type { FuelSession } from "../session.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const DEFAULT_RADIUS_KM = 10;
const MAX_RADIUS_KM = 50;

export const searchStationsInput = z.object({
  product: z
    .string()
    .trim()
    .min(1)
    .describe("The fuel: a code ('GOA', 'G95E5'), an id ('4'), or a plain name ('diesel', 'gasolina 95', 'gasolina 98', 'glp'). See fuel_list_products"),
  latitude: z.number().min(-90).max(90).optional().describe("Latitude of the point to search around, in decimal degrees. Give it with longitude"),
  longitude: z.number().min(-180).max(180).optional().describe("Longitude of the point to search around, in decimal degrees. Give it with latitude"),
  radiusKm: z
    .number()
    .positive()
    .max(MAX_RADIUS_KM)
    .default(DEFAULT_RADIUS_KM)
    .describe(`Radius around the point in kilometres, straight line. Default ${DEFAULT_RADIUS_KM}, at most ${MAX_RADIUS_KM}`),
  municipality: z.string().trim().min(1).max(80).optional().describe("Municipality by name, any case and accents: 'Santander', 'Torrelavega'"),
  province: z.string().trim().min(1).max(60).optional().describe("Province by name or number, any case and accents: 'Cantabria', 'Vizcaya', 'Madrid', '39'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most stations to return, at most ${MAX_LIMIT}`),
  includeRestricted: z.boolean().default(false).describe("Also include stations that sell only to a restricted group (cooperatives, fleets). Default false: public sale only"),
});

type Input = z.infer<typeof searchStationsInput>;

function toHit(station: Station, price: number, unit: StationHit["unit"], distance: number | null): StationHit {
  return {
    stationId: station.id,
    brand: station.brand,
    address: station.address,
    postalCode: station.postalCode,
    locality: station.locality,
    municipality: station.municipality,
    province: station.province,
    hours: station.hours,
    latitude: station.latitude,
    longitude: station.longitude,
    price,
    unit,
    distanceKm: distance,
    publicSale: station.saleType !== "R",
  };
}

/** Cheapest first; among equal prices, the nearest; then by id so the order never wobbles between calls. */
export function byPriceThenDistance(a: StationHit, b: StationHit): number {
  return a.price - b.price || (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.stationId.localeCompare(b.stationId);
}

/**
 * Filters a product's station list by place and ranks it. Pure: the session
 * hands it the list, so it can be tested without a network.
 */
export function rank(
  stations: readonly Station[],
  product: Product,
  input: Input,
  provinceIds: readonly string[] | undefined,
): { total: number; hits: StationHit[] } {
  const unit = unitOf(product);
  const point = input.latitude !== undefined && input.longitude !== undefined ? { latitude: input.latitude, longitude: input.longitude } : undefined;

  let pool = stations.filter((station) => station.price !== null && (input.includeRestricted || station.saleType !== "R"));
  if (provinceIds !== undefined) pool = pool.filter((station) => station.provinceId !== null && provinceIds.includes(station.provinceId));
  if (input.municipality !== undefined) pool = inMunicipality(pool, input.municipality);

  const hits: StationHit[] = [];
  for (const station of pool) {
    let distance: number | null = null;
    if (point !== undefined) {
      // A station with no coordinates cannot be placed on a radius.
      if (station.latitude === null || station.longitude === null) continue;
      // Compared unrounded, so a station just outside the radius is not let in
      // by the 100 m rounding the result shows.
      const km = greatCircleKm(point.latitude, point.longitude, station.latitude, station.longitude);
      if (km > input.radiusKm) continue;
      distance = toTenthKm(km);
    }
    hits.push(toHit(station, station.price ?? 0, unit, distance));
  }
  hits.sort(byPriceThenDistance);
  return { total: hits.length, hits: hits.slice(0, input.limit) };
}

export function checkPlace(input: Input): void {
  const half = (input.latitude === undefined) !== (input.longitude === undefined);
  if (half) {
    throw new PontixError("invalid_input", "Give both latitude and longitude, or neither.", { adapterId: ADAPTER_ID });
  }
  const hasPoint = input.latitude !== undefined;
  if (!hasPoint && input.municipality === undefined && input.province === undefined) {
    throw new PontixError("invalid_input", "Say where: a point (latitude and longitude, with radiusKm) or a municipality and/or a province.", {
      adapterId: ADAPTER_ID,
    });
  }
}

export const searchStationsTool = defineTool<FuelSession, typeof searchStationsInput>({
  name: "search_stations",
  description:
    "Find the cheapest stations for one fuel in Spain, around a point (latitude, longitude, radiusKm, default 10 and at most 50) " +
    "or in a municipality and/or province by name. Public-sale stations only unless includeRestricted. " +
    "Sorted by price, then distance, and cut to limit (default 10, at most 50). Each station has its stationId, brand, address, " +
    "opening hours, price in euros (per litre, or per kilogram for gases: see unit), straight-line distanceKm when a point was given, and coordinates. " +
    "The result says when the prices were taken (updatedAt) and how many stations matched in total. " +
    "Use the stationId with fuel_get_station for every price a station has. Needs no account. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Encuentra las gasolineras más baratas para un combustible en España, alrededor de un punto (latitud, longitud, radiusKm, 10 por defecto y como máximo 50) " +
      "o en un municipio y/o provincia por nombre. Solo las de venta al público salvo includeRestricted. " +
      "Ordenadas por precio y luego distancia, y recortadas a limit (10 por defecto, máximo 50). Cada una trae su stationId, rótulo, dirección, " +
      "horario, precio en euros (por litro, o por kilo en los gases: mira unit), distanceKm en línea recta si se dio un punto, y coordenadas. " +
      "El resultado indica cuándo se tomaron los precios (updatedAt) y cuántas gasolineras coinciden en total. " +
      "Usa el stationId con fuel_get_station para todos los precios de una gasolinera. No necesita cuenta. " +
      "Datos: Ministerio para la Transición Ecológica y el Reto Demográfico, datos abiertos (datos.gob.es).",
  },
  input: searchStationsInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    checkPlace(input);
    const product = resolveProduct(await session.products(), input.product);
    const provinceIds = input.province === undefined ? undefined : resolveProvinces(await session.provinces(), input.province);
    const list = await session.stationsFor(product.id);
    const { total, hits } = rank(list.stations, product, input, provinceIds);
    return {
      attribution: ATTRIBUTION,
      product,
      updatedAt: list.updatedAt,
      total,
      returned: hits.length,
      stations: hits,
    };
  },
});
