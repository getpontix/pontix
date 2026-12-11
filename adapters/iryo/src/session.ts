import { PontixError, TtlCache, type AdapterContext, type AdapterSession, type BrowserFetchInit, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, API, HOME } from "./ids.js";
import { findString, parseJourneys, parseStations } from "./parse.js";
import type { JourneyList, Search, Station } from "./shapes.js";

/** The station list changes a few times a year. */
export const STATIONS_TTL_MS = 24 * 60 * 60 * 1000;

/** What every support and config call of the site's own pages carries. */
const QUERY = "lang=es&kcClient=b2c&requestChannel=WEB";

export const CONFIG_PATH = "/assets/properties/config.json";
export const STATIONS_URL = `${API}/b2c/support/stations?${QUERY}`;
export const SALES_CHANNEL_URL = `${API}/b2c/config/sales-channel?${QUERY}&uuid=`;
export const SEARCH_URL = `${API}/b2c/availability/search`;

export interface IryoSession extends AdapterSession {
  stations(): Promise<readonly Station[]>;
  journeys(search: Search): Promise<JourneyList>;
}

function unavailable(message: string, status?: number): PontixError {
  return new PontixError("upstream_unavailable", message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/** The check came back: the owner has to pass it again, in the panel. Never retried, never worked around. */
function humanCheck(): PontixError {
  return new PontixError(
    "human_check_required",
    "iryo is asking to confirm you are human. Open the Pontix panel, press \"Confirm you're human\" on the iryo card, tick the box in the browser it opens, then ask again.",
    { adapterId: ADAPTER_ID },
  );
}

const looksLikeHtml = (text: string, contentType: string | null): boolean => (contentType ?? "").includes("html") || text.trimStart().startsWith("<");

/**
 * One page of the real browser on iryo.eu, and the API key that page's own
 * config hands every visitor. The key is held here and only here: it goes into
 * a request header and into nothing a tool returns, no message, no log.
 */
class IryoPage {
  #key: string | undefined;

  constructor(private readonly page: BrowserPage) {}

  /** Reads and checks one answer: JSON, or the error that says why not. */
  private async answer(target: string, what: string, init?: BrowserFetchInit): Promise<unknown> {
    const result = await this.page.fetch(target, init);
    if (result.status === 429) {
      throw new PontixError("rate_limited", `iryo is limiting requests (while ${what}). Try again in a few minutes.`, { adapterId: ADAPTER_ID, upstreamStatus: 429 });
    }
    if (result.status === 401) {
      throw new PontixError("upstream_changed", `iryo refused the connector's API key while ${what}: the site changed where it keeps it.`, {
        adapterId: ADAPTER_ID,
        upstreamStatus: 401,
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      // HTML where JSON belongs is the site's human check again, which Cloudflare
      // serves with 403 (or 200 once the page swaps in). An HTML 5xx is an outage page.
      if (looksLikeHtml(result.text, result.contentType) && result.status < 500) throw humanCheck();
      throw unavailable(`iryo did not answer JSON while ${what}.`, result.status);
    }
    if (result.status < 200 || result.status >= 300) throw unavailable(`iryo answered HTTP ${result.status} while ${what}.`, result.status);
    return parsed;
  }

  /** The landing page and the API key. Throws `human_check_required` when the site sent the browser to its check. */
  async prepare(): Promise<void> {
    if (new URL(this.page.url, HOME).pathname.includes("/challenge")) throw humanCheck();
    const config = await this.answer(CONFIG_PATH, "reading the site's configuration");
    const key = findString(config, "apiManager");
    if (key === undefined) {
      throw new PontixError("upstream_changed", "iryo's site configuration no longer carries the API key this connector reads.", { adapterId: ADAPTER_ID });
    }
    this.#key = key;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { "Ocp-Apim-Subscription-Key": this.#key as string, ...extra };
  }

  get(url: string, what: string): Promise<unknown> {
    return this.answer(url, what, { method: "GET", headers: this.headers() });
  }

  post(url: string, body: unknown, what: string): Promise<unknown> {
    return this.answer(url, what, { method: "POST", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify(body) });
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

export function searchBody(search: Search, cfgToken: string): unknown {
  return {
    cfgToken,
    currency: "EUR",
    passengers: Array.from({ length: search.adults }, (_unused, position) => ({ id: `passenger_${position + 1}`, type: "AD" })),
    travels: [{ origin: search.originId, destination: search.destinationId, direction: "outbound", departure: search.date }],
  };
}

export async function createSession(context: AdapterContext): Promise<IryoSession> {
  const cache = new TtlCache<readonly Station[]>(STATIONS_TTL_MS, 1);
  /** One in-flight load, so concurrent callers share a single page. */
  let loading: Promise<readonly Station[]> | undefined;

  /** Opens a page on the home page, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: IryoPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "iryo only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: IryoPage | undefined;
    try {
      page = new IryoPage(await browser.open(HOME));
      await page.prepare();
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw unavailable(`iryo could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  async function loadStations(page: IryoPage): Promise<readonly Station[]> {
    const hit = cache.get("stations");
    if (hit !== undefined) return hit;
    const stations = parseStations(await page.get(STATIONS_URL, "listing stations"));
    // An empty list is not a list: caching it would hide every station for a day.
    if (stations.length > 0) cache.set("stations", stations);
    return stations;
  }

  return {
    async stations() {
      const hit = cache.get("stations");
      if (hit !== undefined) return hit;
      if (loading !== undefined) return loading;
      const load = withPage(loadStations).finally(() => {
        loading = undefined;
      });
      loading = load;
      return load;
    },
    journeys: (search) =>
      withPage(async (page) => {
        const stations = await loadStations(page);
        const salesChannel = await page.get(SALES_CHANNEL_URL, "opening a sales session");
        const cfgToken = findString(salesChannel, "cfgToken");
        if (cfgToken === undefined) {
          throw new PontixError("upstream_changed", "iryo's sales session no longer carries the token this connector reads.", { adapterId: ADAPTER_ID });
        }
        return parseJourneys(await page.post(SEARCH_URL, searchBody(search, cfgToken), "listing journeys"), stations);
      }),
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and opening a browser page at start would hold up every server start.
      // Each tool reports `not_supported`, `human_check_required` or `upstream_unavailable` when it cannot reach the site.
    },
    async close(): Promise<void> {
      // Pages are closed as each call ends; the browser belongs to the runtime.
    },
  };
}
