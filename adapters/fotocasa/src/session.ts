import { HttpClient, PontixError, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { parseListingDetail, parseListingPage } from "./parse.js";
import type { ListingDetail, ListingPage, Operation, SearchQuery } from "./shapes.js";
import { listingPath, searchPath } from "./urls.js";

export interface FotocasaSession extends AdapterSession {
  search(query: SearchQuery): Promise<ListingPage>;
  /** The listing under one operation, or under both (rent first) when none is given. Null when the id is under neither. */
  listing(id: string, operation?: Operation): Promise<ListingDetail | null>;
}

/**
 * Fotocasa serves its public pages to any client that says who it is and which language it reads; a real browser is
 * not needed (confirmed 2026-12-13, no challenge page), so the connector goes through the shared HTTP client, with
 * its rate limit and bounded retries, and says what it is instead of passing for a browser.
 */
const HEADERS: Readonly<Record<string, string>> = {
  accept: "text/html",
  "accept-language": "es-ES,es;q=0.9",
  "user-agent": "pontix-fotocasa (personal read-only client; +https://pontix.dev)",
};

/** `invalid_input` for a place or listing the site answers 404 or 410 for, and an honest `upstream_unavailable` for a refusal. */
function explain(error: unknown, what: string): unknown {
  if (!(error instanceof PontixError)) return error;
  if (error.upstreamStatus === 404 || error.upstreamStatus === 410) {
    return new PontixError("invalid_input", `Fotocasa has no page for that (while ${what}): the place or zone slug does not exist, or the listing is no longer online.`, {
      adapterId: ADAPTER_ID,
      upstreamStatus: error.upstreamStatus,
      cause: error,
    });
  }
  // A 401 or 403 is the shared client's `auth_failed`, which means a credential to fix. There is none here: it is the site refusing.
  if (error.code === "auth_failed") {
    return new PontixError("upstream_unavailable", `Fotocasa refused the request (HTTP ${error.upstreamStatus ?? 403}) while ${what}. It may be blocking automated clients; try again later.`, {
      adapterId: ADAPTER_ID,
      ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
      cause: error,
    });
  }
  return error;
}

export async function createSession(context: AdapterContext): Promise<FotocasaSession> {
  const http = new HttpClient({
    baseUrl: SITE,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: HEADERS,
    // A results page is about 2 MB of HTML.
    timeoutMs: 30_000,
  });

  /** One GET for a page: its HTML, or the error that says why not. */
  async function page(path: string, what: string): Promise<string> {
    try {
      const response = await http.request(path);
      const html = await response.text();
      if (!(response.headers.get("content-type") ?? "").includes("html") && !html.trimStart().startsWith("<")) {
        throw new PontixError("upstream_unavailable", `Fotocasa did not answer a web page while ${what}.`, { adapterId: ADAPTER_ID, upstreamStatus: response.status });
      }
      return html;
    } catch (error) {
      throw explain(error, what);
    }
  }

  async function listingUnder(operation: Operation, id: string): Promise<ListingDetail | null> {
    const html = await page(listingPath(operation, id), "reading a listing");
    const outcome = parseListingDetail(html, id);
    return outcome.found ? outcome.listing : null;
  }

  return {
    async search(query) {
      const html = await page(searchPath(query), "searching listings");
      return parseListingPage(html, query.page);
    },
    async listing(id, operation) {
      if (operation !== undefined) return await listingUnder(operation, id);
      return (await listingUnder("rent", id)) ?? (await listingUnder("sale", id));
    },
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and a request at start would hold up every server start on a 2 MB page.
      // Each tool reports `upstream_unavailable` or `upstream_changed` when it cannot read the site.
    },
    async close(): Promise<void> {
      // Nothing is held between calls.
    },
  };
}
