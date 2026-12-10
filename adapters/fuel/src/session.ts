import { HttpClient, TtlCache, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { toFullList, toPriceList, toProducts, toProvinces, type FullStation, type PriceList } from "./parse.js";
import { ADAPTER_ID } from "./mappers.js";
import type { Product, Province, Station } from "./shapes.js";

export const BASE_URL = "https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes";

/** The Ministry refreshes prices about every half hour, so half an hour is as fresh as it gets. */
export const PRICES_TTL_MS = 30 * 60 * 1000;

/** Products and provinces change a few times a year. */
export const LISTS_TTL_MS = 24 * 60 * 60 * 1000;

/** How many per-product lists are kept at once: one per fuel somebody asked about. */
const MAX_PRODUCT_LISTS = 8;

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools; the other way round would be
 * a cycle.
 */
export interface FuelSession extends AdapterSession {
  products(): Promise<readonly Product[]>;
  provinces(): Promise<readonly Province[]>;
  /** Every station that sells one product (by id), with its price. 4 MB upstream, kept for 30 minutes. */
  stationsFor(productId: string): Promise<PriceList<Station>>;
  /** Every station with every price. 12 MB upstream, kept for 30 minutes. */
  allStations(): Promise<PriceList<FullStation>>;
}

/** One value per key, fetched once however many callers ask at the same time. */
function memo<T>(ttlMs: number, maxEntries: number, produce: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new TtlCache<T>(ttlMs, maxEntries);
  const loading = new Map<string, Promise<T>>();
  return (key) => {
    const hit = cache.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let pending = loading.get(key);
    if (pending === undefined) {
      pending = produce(key)
        .then((value) => {
          // A refused answer throws before this: it is never cached, so the next call asks again.
          cache.set(key, value);
          return value;
        })
        .finally(() => {
          loading.delete(key);
        });
      loading.set(key, pending);
    }
    return pending;
  };
}

export async function createSession(context: AdapterContext): Promise<FuelSession> {
  const http = new HttpClient({
    baseUrl: BASE_URL,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    // Open data, no account: the one thing sent besides `accept` is an honest identification.
    defaultHeaders: { accept: "application/json", "user-agent": "pontix-fuel (open data client)" },
    // The full list is 12 MB and takes about five seconds; a slow link should not turn into a failed call.
    timeoutMs: 60_000,
  });
  const get = (path: string) => http.requestJson<unknown>(path);

  const products = memo(LISTS_TTL_MS, 1, async () => toProducts(await get("/Listados/ProductosPetroliferos/")));
  const provinces = memo(LISTS_TTL_MS, 1, async () => toProvinces(await get("/Listados/Provincias/")));
  const perProduct = memo(PRICES_TTL_MS, MAX_PRODUCT_LISTS, async (id) =>
    toPriceList(await get(`/EstacionesTerrestres/FiltroProducto/${encodeURIComponent(id)}`)),
  );
  const full = memo(PRICES_TTL_MS, 1, async () => toFullList(await get("/EstacionesTerrestres/")));

  return {
    products: () => products("all"),
    provinces: () => provinces("all"),
    stationsFor: (productId) => perProduct(productId),
    allStations: () => full("all"),
    async healthcheck(): Promise<void> {
      // Nothing to check at start: the service is public, with no account or key to prove. A network probe
      // here would hold up every server start on the Ministry's host (slow or unreachable from some networks)
      // and switch the module off over a passing outage. Each tool reports `upstream_unavailable` instead.
    },
    async close(): Promise<void> {
      // The memos hold nothing a new session would reuse: they die with this one.
    },
  };
}
