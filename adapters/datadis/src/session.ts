import {
  AuthSession,
  HttpClient,
  PontixError,
  TtlCache,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core/adapter";
import { createAuthFlow } from "./auth.js";
import { toQueryMonth } from "./dates.js";
import { ADAPTER_ID } from "./mappers.js";
import { toContracts, toHourRecords, toMaxPower, toSupplies } from "./parse.js";
import type { Contract, HourRecord, MaxPowerRecord, Supply } from "./shapes.js";

export const BASE_URL = "https://datadis.es";
const API = "/api-private/api";

/**
 * Datadis answers an identical query about once every 24 hours and refuses the
 * rest, so every answer is kept that long, an empty one included.
 */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** `measurementType` 0 is the hourly curve in kWh; Datadis's other value is quarter-hourly, which is out of scope. */
const MEASUREMENT_HOURLY = "0";

/**
 * The host the NIF and password are sent to. Only the testing override can
 * change it, and it must be https (or a loopback stub), so a typo or a hostile
 * value cannot send credentials over plain HTTP to somewhere else.
 */
function resolveBaseUrl(override: string | undefined): string {
  if (override === undefined || override === "") return BASE_URL;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw new PontixError("invalid_input", "The Datadis base URL override is not a URL.", { adapterId: ADAPTER_ID });
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new PontixError("invalid_input", "The Datadis base URL override must be https (or http on localhost).", { adapterId: ADAPTER_ID });
  }
  return override;
}

/** Datadis is slow: a month of hourly readings can take minutes. */
const DATA_TIMEOUT_MS = 120_000;

/**
 * What every tool in this connector is handed.
 *
 * Its own module rather than a corner of `index.ts`, because each tool file
 * needs the type and `index.ts` needs the tools; the other way round would be
 * a cycle.
 */
export interface DatadisSession extends AdapterSession {
  supplies(): Promise<readonly Supply[]>;
  contracts(supply: Supply): Promise<readonly Contract[]>;
  /** One month (`YYYY-MM`) of hourly consumption, already normalised. */
  consumption(supply: Supply, month: string): Promise<readonly HourRecord[]>;
  /** One month (`YYYY-MM`) of maximum power readings. */
  maxPower(supply: Supply, month: string): Promise<readonly MaxPowerRecord[]>;
}

/** One value per key, fetched once however many callers ask at the same time. */
function memo<T>(maxEntries: number, produce: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new TtlCache<T>(CACHE_TTL_MS, maxEntries);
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

export async function createSession(context: AdapterContext): Promise<DatadisSession> {
  const baseUrl = resolveBaseUrl(context.credentials["baseUrl"]);
  const defaultHeaders = { "user-agent": "pontix-datadis (own account client)" };

  // The sign-in client carries no session and never repeats a failed login.
  const loginClient = new HttpClient({
    baseUrl,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders,
    maxRetries: 0,
  });
  const auth = new AuthSession(createAuthFlow(loginClient), context, ADAPTER_ID);
  const http = new HttpClient({
    baseUrl,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: { ...defaultHeaders, accept: "application/json" },
    timeoutMs: DATA_TIMEOUT_MS,
    // One repeat for the sporadic 500 and 502; a 429 is not worth a second try within the day.
    maxRetries: 1,
    auth,
  });

  /** A GET whose body is JSON, or empty (read as "no rows"); Datadis's own refusals say what they mean. */
  async function get(path: string, query: Readonly<Record<string, string>>): Promise<unknown> {
    try {
      const text = await (await http.request(`${API}/${path}`, { query })).text();
      if (text.trim() === "") return [];
      try {
        return JSON.parse(text) as unknown;
      } catch (cause) {
        throw new PontixError("upstream_changed", `Response from ${path} was not valid JSON`, { adapterId: ADAPTER_ID, cause });
      }
    } catch (error) {
      if (error instanceof PontixError && error.code === "rate_limited") {
        throw new PontixError(
          "rate_limited",
          "Datadis allows each identical query about once every 24 hours and has refused this one. Try again tomorrow, or ask for a different range.",
          { adapterId: ADAPTER_ID, upstreamStatus: 429, ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }), cause: error },
        );
      }
      if (error instanceof PontixError && error.upstreamStatus === 400) {
        throw new PontixError(
          "invalid_input",
          "Datadis rejected the query as invalid (HTTP 400). It does this for a month more than two years back and for a supply its distributor does not serve.",
          { adapterId: ADAPTER_ID, upstreamStatus: 400, cause: error },
        );
      }
      throw error;
    }
  }

  const supplies = memo<readonly Supply[]>(1, async () => toSupplies(await get("get-supplies-v2", {})));

  // Keys are the query's own values as JSON, never a credential or a token: the CUPS identifies a supply, nothing more.
  const contracts = memo<readonly Contract[]>(50, async (key) => {
    const [cups = "", distributorCode = ""] = JSON.parse(key) as string[];
    return toContracts(await get("get-contract-detail-v2", { cups, distributorCode }));
  });

  const consumption = memo<readonly HourRecord[]>(300, async (key) => {
    const [cups = "", distributorCode = "", pointType = "", month = ""] = JSON.parse(key) as string[];
    const query = {
      cups,
      distributorCode,
      startDate: toQueryMonth(month),
      endDate: toQueryMonth(month),
      measurementType: MEASUREMENT_HOURLY,
      pointType,
    };
    // Keyed by the whole query, so two supplies or two months never share an entry.
    return toHourRecords(await get("get-consumption-data-v2", query), month);
  });

  const maxPower = memo<readonly MaxPowerRecord[]>(300, async (key) => {
    const [cups = "", distributorCode = "", month = ""] = JSON.parse(key) as string[];
    const query = { cups, distributorCode, startDate: toQueryMonth(month), endDate: toQueryMonth(month) };
    return toMaxPower(await get("get-max-power-v2", query), month);
  });

  return {
    supplies: () => supplies("all"),
    contracts: (supply) => contracts(JSON.stringify([supply.cups, supply.distributorCode])),
    consumption: (supply, month) => consumption(JSON.stringify([supply.cups, supply.distributorCode, supply.pointType, month])),
    maxPower: (supply, month) => maxPower(JSON.stringify([supply.cups, supply.distributorCode, month])),
    async healthcheck(): Promise<void> {
      // Signing in proves the NIF and password. The data routes are not probed: each is limited to
      // one identical query a day, and a probe would spend it.
      await auth.token();
    },
    async close(): Promise<void> {
      // The caches hold nothing a new session would reuse: they die with this one.
    },
  };
}
