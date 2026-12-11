import { z } from "@pontix/core/adapter";

/**
 * Normalised shapes returned to the model. They are ours, not the Ministry's:
 * a mapper may change where a value is read from, never what a tool promises.
 */

/** The line every result carries: the data is open and asks for a credit. */
export const ATTRIBUTION =
  "Data: Ministerio para la Transición Ecológica y el Reto Demográfico, open data (datos.gob.es). Prices are reported by the stations and refreshed about every 30 minutes.";

export const product = z.object({
  id: z.string(),
  name: z.string(),
  /** Short code such as `GOA` or `G95E5`; accepted wherever a product is asked for. */
  abbreviation: z.string().nullable(),
});

export const productList = z.object({ products: z.array(product) });

export const province = z.object({ id: z.string(), name: z.string() });
export const provinceList = z.object({ provinces: z.array(province) });

/** One station as the list gives it. `price` is only there in a per-product list. */
export const station = z.object({
  id: z.string(),
  brand: z.string().nullable(),
  address: z.string().nullable(),
  postalCode: z.string().nullable(),
  locality: z.string().nullable(),
  municipality: z.string().nullable(),
  province: z.string().nullable(),
  provinceId: z.string().nullable(),
  hours: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  saleType: z.string().nullable(),
  price: z.number().nullable(),
});

export const stationList = z.object({
  fecha: z.string().nullable(),
  result: z.string(),
  stations: z.array(station),
});

export type Product = z.infer<typeof product>;
export type Province = z.infer<typeof province>;
export type Station = z.infer<typeof station>;

/** What a search hands back for one station. */
export interface StationHit {
  readonly stationId: string;
  readonly brand: string | null;
  readonly address: string | null;
  readonly postalCode: string | null;
  readonly locality: string | null;
  readonly municipality: string | null;
  readonly province: string | null;
  readonly hours: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  /** In euros, per litre (per kilogram for the gases and hydrogen: see `unit`). */
  readonly price: number;
  readonly unit: "EUR/l" | "EUR/kg";
  /** Straight-line kilometres from the point asked for; null when no point was given. */
  readonly distanceKm: number | null;
  /** False for a station that sells only to a restricted group (a cooperative, a fleet). */
  readonly publicSale: boolean;
}
