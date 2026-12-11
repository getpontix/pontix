import { PontixError, TtlCache, type AdapterContext, type AdapterSession, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { extractAuthToken, parseJourneys, parsePackages, parseStations } from "./parse.js";
import type { FarePackage, Journey, Search, Station } from "./shapes.js";

const JOURNEY_PORTLET = "com_babel_alsa_espania_journeysearch_web_JourneySearchPortlet_INSTANCE_21651890";
const PURCHASE_PORTLET = "com_babel_alsa_espania_purchase_web_PurchasePortlet";

/** The station lists change a few times a year. */
export const STATIONS_TTL_MS = 24 * 60 * 60 * 1000;

/** How many per-origin destination lists are kept at once. */
const MAX_DESTINATION_LISTS = 16;

export interface AlsaSession extends AdapterSession {
  /** Every origin, or the destinations reachable from `originId` when given. */
  stations(originId?: string): Promise<readonly Station[]>;
  journeys(search: Search): Promise<Journey[]>;
  farePackages(search: Search, journeyIndex: number): Promise<FarePackage[]>;
}

export function stationsPath(originId?: string): string {
  const resource = originId === undefined ? "GetOriginsResourceCommand" : "GetDestinationsResourceCommand";
  return (
    `/home?p_p_id=${JOURNEY_PORTLET}&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_resource_id=${resource}` +
    `&p_p_cacheability=cacheLevelPage&usualStations=false` +
    (originId === undefined ? "" : `&originStationId=${encodeURIComponent(originId)}`)
  );
}

export function searchPath(search: Search, token: string): string {
  const [year, month, day] = search.date.split("-");
  const date = encodeURIComponent(`${day}/${month}/${year}`);
  return (
    `/checkout?p_p_id=${PURCHASE_PORTLET}&p_p_lifecycle=1&p_p_state=normal&p_p_mode=view` +
    `&_${PURCHASE_PORTLET}_javax.portlet.action=SearchJourneysAction&p_auth=${encodeURIComponent(token)}&alsaspam=` +
    `&originStationId=${encodeURIComponent(search.originId)}&destinationStationId=${encodeURIComponent(search.destinationId)}` +
    `&departureDate=${date}&returnDate=&seats=${search.adults}&promoCode=&youngPromoCode=&travelType=OUTWARD&employee=false` +
    `&passengerType-1=${search.adults}`
  );
}

function resourcePath(resource: string, extra = ""): string {
  return (
    `/checkout?p_p_id=${PURCHASE_PORTLET}&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_resource_id=${resource}` +
    `&p_p_cacheability=cacheLevelPage${extra}&journeyDirection=I`
  );
}

export const journeyListPath = (): string => resourcePath("GetJourneyListResource");
export const packagesPath = (journeyIndex: number): string => resourcePath("GetPackageFaresResource", `&journeyIndex=${journeyIndex}`);

function unavailable(message: string, status?: number): PontixError {
  return new PontixError("upstream_unavailable", message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/** One page of the real browser, with the checks every answer from the site needs. */
class AlsaPage {
  constructor(private readonly page: BrowserPage) {}

  private async get(path: string, what: string): Promise<string> {
    const result = await this.page.fetch(path);
    if (result.status === 429) {
      throw new PontixError("rate_limited", `ALSA is limiting requests (while ${what}). Try again in a few minutes.`, {
        adapterId: ADAPTER_ID,
        upstreamStatus: 429,
      });
    }
    if (result.status !== 200) {
      throw unavailable(`ALSA answered HTTP ${result.status} while ${what}.`, result.status);
    }
    return result.text;
  }

  /** The answer parsed as JSON. The site labels some JSON `application/text`, so the type is not checked. */
  async json(path: string, what: string): Promise<unknown> {
    const text = await this.get(path, what);
    try {
      return JSON.parse(text);
    } catch {
      const challenge = text.includes("_Incapsula_Resource");
      throw unavailable(
        challenge
          ? `ALSA's bot protection answered with a challenge page while ${what}, and the browser did not pass it. Try again later.`
          : `ALSA did not answer JSON while ${what}.`,
      );
    }
  }

  /** Loads the home page's token and stores the search in the site's session; its answer is not read. */
  async prepareSearch(search: Search): Promise<void> {
    const home = await this.get("/", "loading the home page");
    const token = extractAuthToken(home);
    if (token === undefined) {
      throw unavailable("ALSA's home page did not carry the session token this connector needs (a challenge page, or the site changed).");
    }
    await this.get(searchPath(search, token), "starting the search");
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

export async function createSession(context: AdapterContext): Promise<AlsaSession> {
  const lists = new TtlCache<readonly Station[]>(STATIONS_TTL_MS, MAX_DESTINATION_LISTS + 1);

  /** Opens a page, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: AlsaPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "ALSA only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service) or install Google Chrome.",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: AlsaPage | undefined;
    try {
      page = new AlsaPage(await browser.open(`${SITE}/`));
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw unavailable(`ALSA could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  /** One in-flight load per list, so concurrent callers share a single page. */
  const loading = new Map<string, Promise<readonly Station[]>>();

  return {
    async stations(originId) {
      const key = originId ?? "origins";
      const hit = lists.get(key);
      if (hit !== undefined) return hit;
      const inFlight = loading.get(key);
      if (inFlight !== undefined) return inFlight;
      const load = withPage(async (page) =>
        parseStations(await page.json(stationsPath(originId), originId === undefined ? "listing origins" : "listing destinations")),
      )
        .then((stations) => {
          // An empty list is not a list: caching it would hide every station for a day.
          if (stations.length > 0) lists.set(key, stations);
          return stations;
        })
        .finally(() => loading.delete(key));
      loading.set(key, load);
      return load;
    },
    journeys: (search) =>
      withPage(async (page) => {
        await page.prepareSearch(search);
        return parseJourneys(await page.json(journeyListPath(), "listing journeys"));
      }),
    farePackages: (search, journeyIndex) =>
      withPage(async (page) => {
        await page.prepareSearch(search);
        // The site answers an empty body for the packages unless the journey list was fetched first in the same session.
        const journeys = parseJourneys(await page.json(journeyListPath(), "listing journeys"));
        if (!journeys.some((journey) => journey.index === journeyIndex)) {
          throw new PontixError(
            "invalid_input",
            `journeyIndex ${journeyIndex} is not in this search (valid: ${journeys.map((journey) => journey.index).join(", ") || "none"}). Use an index from alsa_search_journeys for the same stations and date.`,
            { adapterId: ADAPTER_ID },
          );
        }
        return parsePackages(await page.json(packagesPath(journeyIndex), "listing fare packages"));
      }),
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and opening a browser page at start would hold up every server start.
      // Each tool reports `not_supported` or `upstream_unavailable` when it cannot reach the site.
    },
    async close(): Promise<void> {
      // Pages are closed as each call ends; the browser belongs to the runtime.
    },
  };
}
