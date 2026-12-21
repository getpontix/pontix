import { HttpClient, PontixError, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { parseOfferPage, parseSearchPage } from "./parse.js";
import type { OfferDetail, SearchPage, SearchQuery } from "./shapes.js";
import { isOfferId, offerId, offerUrl, searchUrl } from "./urls.js";

export interface TecnoempleoSession extends AdapterSession {
  search(query: SearchQuery): Promise<SearchPage>;
  /** One offer, from its URL on tecnoempleo.com or from its bare hex id. */
  offer(offer: string): Promise<OfferDetail>;
}

/**
 * Tecnoempleo serves its public pages to a client that says who it is and which language it reads, so the connector
 * goes through the shared HTTP client (rate limit, bounded retries) and says what it is instead of passing for a browser.
 */
const HEADERS: Readonly<Record<string, string>> = {
  accept: "text/html",
  "accept-language": "es-ES,es;q=0.9",
  "user-agent": "pontix-tecnoempleo (personal read-only client; +https://pontix.dev)",
};

/** Where a bare offer id is asked for: the site resolves an offer by the `rf-<id>` its URLs end with, whatever comes before. */
const BARE_ID_PATH = "/oferta/rf-";

/** What a bot challenge page carries: Cloudflare's interstitial and its script, or a page titled as a check. */
const CHALLENGE = /<title>\s*(?:just a moment|attention required|access denied|un momento|verificando)|cf-chl-|challenge-platform|cf-browser-verification/i;

/** The site refusing is `upstream_unavailable`; a missing offer or page is `invalid_input`. Never a credential to fix. */
function explain(error: unknown, what: string): unknown {
  if (!(error instanceof PontixError)) return error;
  if (error.upstreamStatus === 404 || error.upstreamStatus === 410) {
    return new PontixError("invalid_input", `Tecnoempleo has no page for that (while ${what}): the offer is no longer online, or the address is wrong.`, {
      adapterId: ADAPTER_ID,
      upstreamStatus: error.upstreamStatus,
      cause: error,
    });
  }
  // A 401 or 403 is the shared client's `auth_failed`, which means a credential to fix. There is none here: it is the site refusing.
  if (error.code === "auth_failed") {
    return new PontixError("upstream_unavailable", `Tecnoempleo refused the request (HTTP ${error.upstreamStatus ?? 403}) while ${what}. It may be blocking automated clients; try again later.`, {
      adapterId: ADAPTER_ID,
      ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
      cause: error,
    });
  }
  return error;
}

export async function createSession(context: AdapterContext): Promise<TecnoempleoSession> {
  const http = new HttpClient({
    baseUrl: SITE,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: HEADERS,
    timeoutMs: 30_000,
  });

  /** One GET for a page: its HTML, or the error that says why not. A bot challenge is an error and is never worked around. */
  async function page(url: string, what: string): Promise<string> {
    try {
      const response = await http.request(url);
      const html = await response.text();
      if (CHALLENGE.test(html)) {
        throw new PontixError("upstream_unavailable", `Tecnoempleo answered a bot check instead of the page while ${what}. Pontix does not get past it; try again later.`, {
          adapterId: ADAPTER_ID,
          upstreamStatus: response.status,
        });
      }
      if (!(response.headers.get("content-type") ?? "").includes("html") && !html.trimStart().startsWith("<")) {
        throw new PontixError("upstream_unavailable", `Tecnoempleo did not answer a web page while ${what}.`, { adapterId: ADAPTER_ID, upstreamStatus: response.status });
      }
      return html;
    } catch (error) {
      throw explain(error, what);
    }
  }

  return {
    async search(query) {
      const html = await page(searchUrl(query), "searching offers");
      return parseSearchPage(html, query.page ?? 1);
    },
    async offer(offer) {
      const url = isOfferId(offer.trim().toLowerCase()) ? `${SITE}${BARE_ID_PATH}${offerId(offer)}` : offerUrl(offer);
      return parseOfferPage(await page(url, "reading an offer"));
    },
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and a request at start would load the site for nothing.
      // Each tool reports `upstream_unavailable` or `upstream_changed` when it cannot read the site.
    },
    async close(): Promise<void> {
      // Nothing is held between calls.
    },
  };
}
