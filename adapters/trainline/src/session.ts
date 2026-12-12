import { PontixError, type AdapterContext, type AdapterSession, type BrowserFetchInit, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, HOME, SITE } from "./ids.js";
import { parseJourneys, parseStations } from "./parse.js";
import type { JourneyList, Search, Station } from "./shapes.js";

/**
 * The carriers' connections the site's own location search asks for. It mirrors the request the page sends
 * (a bare `?locale=…&searchTerm=…` answered 400 when probed) and has NOT been proven to be the shortest
 * list that works: check it live when the site changes.
 */
export const LOCATION_CONNECTIONS = ["atoc", "benerail", "renfe", "ilsa", "ouigoes", "sncf"].map((name) => `urn:trainline:connection:${name}`);

export const LOCATIONS_PATH = "/api/locations-search/v2/search";
export const SEARCH_PATH = "/api/journey-search/";
export const RESULTS_PATH = "/book/results";

/** What the site's own pages send with the search. Kept in one place, so a header the site starts to require is one line. */
export const SEARCH_HEADERS: Readonly<Record<string, string>> = { "content-type": "application/json", accept: "application/json" };
const LOCATION_HEADERS: Readonly<Record<string, string>> = { accept: "application/json" };

/** The passenger's age on the travel date. Trainline prices an adult, and every adult is asked for the same age. */
const ADULT_AGE = 30;

export interface TrainlineSession extends AdapterSession {
  stations(query: string): Promise<readonly Station[]>;
  journeys(search: Search): Promise<JourneyList>;
}

export function locationsUrl(query: string): string {
  const connections = LOCATION_CONNECTIONS.map((urn) => `&connections=${urn}`).join("");
  return `${LOCATIONS_PATH}?locale=es-es&searchTerm=${encodeURIComponent(query)}${connections}`;
}

/** The date of birth of an adult who is `ADULT_AGE` on `date` (YYYY-MM-DD); 29 February falls back to the 28th. */
export function adultBirthDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const born = new Date(Date.UTC(year - ADULT_AGE, month - 1, day));
  const safeDay = born.getUTCMonth() === month - 1 ? day : 28;
  return `${String(year - ADULT_AGE).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(safeDay).padStart(2, "0")}`;
}

/** The body the site's results page posts: one adult per traveller, one way, leaving after the given time. */
export function searchBody(search: Search): unknown {
  const born = adultBirthDate(search.date);
  return {
    passengers: Array.from({ length: search.adults }, () => ({ dateOfBirth: born })),
    isEurope: false,
    cards: [],
    transitDefinitions: [
      { direction: "outward", origin: search.originId, destination: search.destinationId, journeyDate: { type: "departAfter", time: `${search.date}T${search.time}:00` } },
    ],
    type: "single",
    maximumJourneys: 8,
    includeRealtime: true,
    applyFareDiscounts: true,
    directSearch: false,
    composition: ["through", "multiFare"],
    autoApplyCorporateCodes: false,
    origin: search.originId,
    destination: search.destinationId,
    searchSpecificRequests: { includeCheaperSlowerJourneys: true, maxSplitPoints: 2 },
  };
}

/** The site's own results page for a search: the page whose scripts make the same request and clear the site's check on their own. */
export function resultsUrl(search: Search): string {
  const born = adultBirthDate(search.date);
  const query = new URLSearchParams({
    origin: search.originId,
    destination: search.destinationId,
    outwardDate: `${search.date}T${search.time}:00`,
    outwardDateType: "departAfter",
    journeySearchType: "single",
  });
  for (let traveller = 0; traveller < search.adults; traveller += 1) query.append("passengers[]", born);
  query.append("lang", "es");
  return `${SITE}${RESULTS_PATH}?${query.toString()}`;
}

function unavailable(message: string, status?: number): PontixError {
  return new PontixError("upstream_unavailable", message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/**
 * The check came back: the owner has to pass it again, in the panel. Never retried by the connector, never worked around.
 * It is a `human_check_required` error of its own class so a search can tell the site's interstitial from other failures.
 */
export class HumanCheck extends PontixError {
  constructor() {
    super(
      "human_check_required",
      "Trainline is asking to confirm you are human. Open the Pontix panel, press \"Confirm you're human\" on the Trainline card, pass the check in the browser it opens, then ask again.",
      { adapterId: ADAPTER_ID },
    );
  }
}

/** The 403 interstitial specifically: the one human check a search may still get past by opening the site's results page. */
class Interstitial extends HumanCheck {}

const looksLikeHtml = (text: string, contentType: string | null): boolean => (contentType ?? "").includes("html") || text.trimStart().startsWith("<");

/** Where the page is, and whether that is the site's own bot protection (DataDome) instead of the page asked for. */
function onCheck(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, HOME);
  } catch {
    return true;
  }
  return parsed.host !== new URL(SITE).host || parsed.href.includes("captcha-delivery");
}

/** DataDome refuses a request with `403 { "url": "https://geo.captcha-delivery.com/interstitial/…" }`, which the site's scripts then clear. */
function isInterstitial(status: number, parsed: unknown): boolean {
  if (status !== 403 || typeof parsed !== "object" || parsed === null) return false;
  const url = (parsed as Record<string, unknown>)["url"];
  return typeof url === "string" && url.includes("captcha-delivery");
}

/** The booking app's version as its HTML sets it: `window.__VERSION__="4.48.33188"`. */
export function appVersionIn(html: string): string | undefined {
  return /__VERSION__\s*=\s*"(\d+(?:\.\d+){1,3})"/.exec(html)?.[1];
}

/** One page of the real browser on thetrainline.com. */
class TrainlinePage {
  constructor(private readonly page: BrowserPage) {}

  /** Reads and checks one answer: JSON, or the error that says why not. */
  private async answer(target: string, what: string, init: BrowserFetchInit): Promise<unknown> {
    const result = await this.page.fetch(target, init);
    if (result.status === 429) {
      throw new PontixError("rate_limited", `Trainline is limiting requests (while ${what}). Try again in a few minutes.`, { adapterId: ADAPTER_ID, upstreamStatus: 429 });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      // HTML where JSON belongs is the site's human check again. An HTML 5xx is an outage page.
      if (looksLikeHtml(result.text, result.contentType) && result.status < 500) throw new HumanCheck();
      throw unavailable(`Trainline did not answer JSON while ${what}.`, result.status);
    }
    if (isInterstitial(result.status, parsed)) throw new Interstitial();
    if (result.status < 200 || result.status >= 300) throw unavailable(`Trainline answered HTTP ${result.status} while ${what}.`, result.status);
    return parsed;
  }

  /** Throws `human_check_required` when the browser landed on the site's check instead of the page. */
  prepare(): void {
    if (onCheck(this.page.url)) throw new HumanCheck();
  }

  stations(query: string): Promise<unknown> {
    return this.answer(locationsUrl(query), "searching stations", { method: "GET", headers: LOCATION_HEADERS });
  }

  /**
   * The booking app's version, which its search API requires as `x-version` (without it, 401). The results page
   * names it in its HTML (`window.__VERSION__`); the home page belongs to another app with another version.
   */
  private async appVersion(): Promise<string> {
    const result = await this.page.fetch(RESULTS_PATH, { method: "GET", headers: { accept: "text/html" } });
    if (result.status === 429) {
      throw new PontixError("rate_limited", "Trainline is limiting requests (while reading its app version). Try again in a few minutes.", {
        adapterId: ADAPTER_ID,
        upstreamStatus: 429,
      });
    }
    const version = appVersionIn(result.text);
    if (version === undefined) {
      // DataDome can refuse the page itself, as it refuses a first search: same way out.
      if (result.status === 403) throw new Interstitial();
      if (result.status >= 500) throw unavailable(`Trainline answered HTTP ${result.status} while reading its app version.`, result.status);
      throw new PontixError("upstream_changed", "Trainline's results page no longer names its app version, which its search needs.", {
        adapterId: ADAPTER_ID,
      });
    }
    return version;
  }

  /** One POST of the search, after reading the app version. Never retried here: the runtime does not retry a POST either. */
  async search(search: Search): Promise<unknown> {
    const version = await this.appVersion();
    return this.answer(SEARCH_PATH, "listing journeys", {
      method: "POST",
      headers: { ...SEARCH_HEADERS, "x-version": version },
      body: JSON.stringify(searchBody(search)),
    });
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

export async function createSession(context: AdapterContext): Promise<TrainlineSession> {
  /** Opens a page on `start`, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(start: string, use: (page: TrainlinePage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "Trainline only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: TrainlinePage | undefined;
    try {
      page = new TrainlinePage(await browser.open(start));
      page.prepare();
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw unavailable(`Trainline could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  return {
    async stations(query) {
      return parseStations(await withPage(HOME, (page) => page.stations(query)));
    },
    async journeys(search) {
      // The first POST goes out from the home page. DataDome often answers the first requests of a visit with
      // its interstitial, which only the site's own scripts clear, so a connector that fetches cannot get past it.
      try {
        return parseJourneys(await withPage(HOME, (page) => page.search(search)));
      } catch (error) {
        if (!(error instanceof Interstitial)) throw error;
      }
      // So the second attempt opens the site's own results page for this search, whose scripts run the interstitial
      // as they do for a person and set the cookie, and posts once more from there. That is the last POST of the call:
      // a second interstitial is the human check, which the owner passes in the panel. Nothing is solved, clicked or copied.
      return parseJourneys(await withPage(resultsUrl(search), (page) => page.search(search)));
    },
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and opening a browser page at start would hold up every server start.
      // Each tool reports `not_supported`, `human_check_required` or `upstream_unavailable` when it cannot reach the site.
    },
    async close(): Promise<void> {
      // Pages are closed as each call ends; the browser belongs to the runtime.
    },
  };
}
