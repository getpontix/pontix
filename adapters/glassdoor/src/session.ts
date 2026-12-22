import { type AdapterContext, type AdapterSession, type BrowserPage, PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN, parseListingId } from "./ids.js";
import { pageKind } from "./page.js";
import { parseLocations, parseOffer, parseSearch } from "./parse.js";
import type { Offer, PostedWithin, SearchPage } from "./shapes.js";
import { locationLookupPath, offerPath, searchPath } from "./urls.js";

/** What a search asks for: the place is a Spanish city NAME, which the session resolves to the site's own city. */
export interface PlainSearch {
  keyword?: string | undefined;
  location?: string | undefined;
  postedWithin?: PostedWithin | undefined;
}

/** A search answer, with the city the name was resolved to so the caller sees what was searched. */
export interface SearchResult extends SearchPage {
  city: { name: string; region: string | undefined } | undefined;
}

export interface GlassdoorSession extends AdapterSession {
  /** The first page of one search: the only page a visitor without an account gets (the next ones repeat it). */
  search(query: PlainSearch): Promise<SearchResult>;
  /** One offer by its listing id, or by a Glassdoor link that holds it. */
  offer(idOrLink: string): Promise<Offer>;
}

const HOME = `${ORIGIN}/`;
const HTML_HEADERS: Readonly<Record<string, string>> = { accept: "text/html" };
const JSON_HEADERS: Readonly<Record<string, string>> = { accept: "application/json" };

function unavailable(message: string, status?: number): PontixError {
  return new PontixError("upstream_unavailable", message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/** The check came back: the owner has to pass it again, in the panel. Never retried by the connector, never worked around. */
export class HumanCheck extends PontixError {
  constructor() {
    super(
      "human_check_required",
      "Glassdoor is asking to confirm you are human. Open the Pontix panel, press \"Confirm you're human\" on the Glassdoor card, pass the check in the browser it opens, then ask again.",
      { adapterId: ADAPTER_ID },
    );
  }
}

const changed = (what: string): PontixError =>
  new PontixError("upstream_changed", `Glassdoor's answer no longer has the shape of ${what}, so it cannot be read reliably. The site probably changed; report this.`, { adapterId: ADAPTER_ID });

const looksLikeHtml = (text: string, contentType: string | null): boolean => (contentType ?? "").includes("html") || text.trimStart().startsWith("<");

/** Whether the page the browser landed on is still the site's own. */
function onSite(url: string): boolean {
  try {
    return new URL(url, HOME).host === new URL(ORIGIN).host;
  } catch {
    return false;
  }
}

/** One page of the real browser on www.glassdoor.es. */
class GlassdoorPage {
  constructor(private readonly page: BrowserPage) {}

  /** Throws `human_check_required` when the browser landed off the site instead of on the home page. */
  prepare(): void {
    if (!onSite(this.page.url)) throw new HumanCheck();
  }

  /**
   * One same-origin GET: the answer's text, or the error that says why there is none. A 404 or 410 means the caller's
   * id is wrong only when `missing` says what is missing (an offer); for a search or the city lookup it means the route
   * itself moved, which is the site's change, not the caller's mistake.
   */
  private async get(
    path: string,
    what: string,
    headers: Readonly<Record<string, string>>,
    missing?: string,
  ): Promise<{ text: string; status: number; html: boolean }> {
    let result;
    try {
      result = await this.page.fetch(path, { method: "GET", headers });
    } catch (error) {
      // Unlike Indeed, no redirect to a sign-in page was ever seen on Glassdoor, so a failed fetch is NOT read as a
      // request to sign in: it keeps the browser's own reason ("Failed to fetch" included). Add a sign-in mapping
      // here only for a concrete case that was observed.
      if (error instanceof PontixError) throw error;
      const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
      throw unavailable(`The browser could not load Glassdoor while ${what}: ${reason}.`);
    }
    if (result.status === 429) {
      throw new PontixError("rate_limited", `Glassdoor is limiting requests (while ${what}). Try again in a few minutes.`, { adapterId: ADAPTER_ID, upstreamStatus: 429 });
    }
    const html = looksLikeHtml(result.text, result.contentType);
    // The visitor check answers with a 403 or a 503 (or even a 200): the status says nothing, the page does.
    if (html && pageKind(result.text) === "challenge") throw new HumanCheck();
    if (result.status >= 500) throw unavailable(`Glassdoor answered HTTP ${result.status} while ${what}.`, result.status);
    if (result.status === 401 || result.status === 403) throw unavailable(`Glassdoor refused the request (HTTP ${result.status}) while ${what}. Try again later.`, result.status);
    if (result.status === 404 || result.status === 410) {
      if (missing !== undefined) {
        throw new PontixError("invalid_input", `Glassdoor has no ${missing} (while ${what}): it is no longer online, or the id is wrong.`, { adapterId: ADAPTER_ID, upstreamStatus: result.status });
      }
      throw new PontixError(
        "upstream_changed",
        `Glassdoor answered HTTP ${result.status} while ${what}: the address it used to answer moved. The site probably changed; report this.`,
        { adapterId: ADAPTER_ID, upstreamStatus: result.status },
      );
    }
    if (result.status < 200 || result.status >= 300) throw unavailable(`Glassdoor answered HTTP ${result.status} while ${what}.`, result.status);
    return { text: result.text, status: result.status, html };
  }

  /** A page that carries the site's data: its HTML, or the error that says why not. */
  async html(path: string, what: string, missing?: string): Promise<string> {
    const got = await this.get(path, what, HTML_HEADERS, missing);
    if (!got.html) throw unavailable(`Glassdoor did not answer a web page while ${what}.`, got.status);
    if (pageKind(got.text) !== "results") throw changed("a results page");
    return got.text;
  }

  /** The city autocomplete's answer: its JSON text, which must be a list. */
  async list(path: string, what: string): Promise<string> {
    const got = await this.get(path, what, JSON_HEADERS);
    let parsed: unknown;
    try {
      parsed = JSON.parse(got.text);
    } catch {
      parsed = undefined;
    }
    if (!Array.isArray(parsed)) throw changed("a list of places");
    return got.text;
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

/** A name as compared with another: no accents, no case, single spaces. */
const comparable = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

export async function createSession(context: AdapterContext): Promise<GlassdoorSession> {
  /** Opens a page on the home page, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: GlassdoorPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "Glassdoor only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: GlassdoorPage | undefined;
    try {
      page = new GlassdoorPage(await browser.open(HOME));
      page.prepare();
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
      throw unavailable(`Glassdoor could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  return {
    async search(query) {
      const keyword = query.keyword?.trim() || undefined;
      const location = query.location?.trim() || undefined;
      if (keyword === undefined && location === undefined) {
        throw new PontixError("invalid_input", "A search needs a keyword or a location.", { adapterId: ADAPTER_ID });
      }
      // Built first: a search that cannot be asked is refused before a browser page is opened.
      if (keyword !== undefined) searchPath({ keyword, postedWithin: query.postedWithin });
      const lookup = location === undefined ? undefined : locationLookupPath(location);
      return withPage(async (page) => {
        let city;
        if (lookup !== undefined) {
          // Cities of another country are skipped when the answer says which country they are in. The lookup answers a
          // region's name with one of its cities (Andalucía → Sevilla), so a city is taken only when its name starts
          // with what was asked: a region is refused instead of silently searching one of its cities.
          const asked = comparable(location ?? "");
          city = parseLocations(await page.list(lookup, "looking up the city")).find(
            (place) => (place.country === undefined || place.country === "ES") && comparable(place.name).startsWith(asked),
          );
          if (city === undefined) {
            throw new PontixError(
              "invalid_input",
              `Glassdoor knows no Spanish city by the name "${location}". Use the name of a city (for example Madrid or Valencia): regions are not supported, only cities.`,
              { adapterId: ADAPTER_ID },
            );
          }
        }
        const path = searchPath({ keyword, city: city === undefined ? undefined : { id: city.id, name: city.name }, postedWithin: query.postedWithin });
        const found = parseSearch(await page.html(path, "searching offers"));
        return { ...found, city: city === undefined ? undefined : { name: city.name, region: city.region } };
      });
    },
    async offer(idOrLink) {
      const id = parseListingId(idOrLink);
      const path = offerPath(id);
      const offer = parseOffer(await withPage((page) => page.html(path, "reading an offer", "offer with that id")), id);
      if (offer === undefined) {
        throw new PontixError("invalid_input", "Glassdoor has no offer with that id: it is no longer online, or the id is wrong.", { adapterId: ADAPTER_ID });
      }
      return offer;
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
