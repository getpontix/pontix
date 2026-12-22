import { HttpClient, PontixError, type AdapterContext, type AdapterSession } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import { parseOffer, parseSearch } from "./parse.js";
import type { OfferDetail, SearchPage, SearchQuery } from "./shapes.js";
import { offerId, offerUrl, parseLang, parsePage, searchRequest } from "./urls.js";

export interface EuresSession extends AdapterSession {
  search(query: SearchQuery): Promise<SearchPage>;
  /** One vacancy by the id a search returns, in the language asked for. Without one it reads English; the get_offer tool always asks for its own default, Spanish. */
  offer(id: string, lang?: string): Promise<OfferDetail>;
}

/**
 * The portal's JSON API answers a client that says who it is, so the connector goes through the shared HTTP client
 * (rate limit, bounded retries) and does not pass for a browser.
 */
const HEADERS: Readonly<Record<string, string>> = {
  accept: "application/json",
  "user-agent": "pontix-eures (personal read-only client; +https://pontix.dev)",
};

/** The portal refusing is `upstream_unavailable`; a vacancy that is gone is `invalid_input`. Never a credential to fix. */
function explain(error: unknown, what: string): unknown {
  if (!(error instanceof PontixError)) return error;
  if (error.upstreamStatus === 404 || error.upstreamStatus === 410) {
    return new PontixError("invalid_input", `EURES has no vacancy for that (while ${what}): it is no longer online, or the id is wrong.`, {
      adapterId: ADAPTER_ID,
      upstreamStatus: error.upstreamStatus,
      cause: error,
    });
  }
  // A 401 or 403 is the shared client's `auth_failed`, which means a credential to fix. There is none here: it is the portal refusing.
  if (error.code === "auth_failed") {
    return new PontixError("upstream_unavailable", `EURES refused the request (HTTP ${error.upstreamStatus ?? 403}) while ${what}. It may be blocking automated clients; try again later.`, {
      adapterId: ADAPTER_ID,
      ...(error.upstreamStatus === undefined ? {} : { upstreamStatus: error.upstreamStatus }),
      cause: error,
    });
  }
  return error;
}

const changed = (what: string): PontixError =>
  new PontixError("upstream_changed", `EURES's answer no longer has the shape of ${what}, so it cannot be read reliably. The portal probably changed; report this.`, { adapterId: ADAPTER_ID });

export async function createSession(context: AdapterContext): Promise<EuresSession> {
  const http = new HttpClient({
    baseUrl: SITE,
    adapterId: ADAPTER_ID,
    limiter: context.limiter,
    logger: context.logger,
    defaultHeaders: HEADERS,
    timeoutMs: 30_000,
  });

  /** One request, its JSON answer, or the error that says why not. */
  async function json(url: string, options: { method: "GET" | "POST"; body?: unknown }, what: string): Promise<unknown> {
    try {
      const response = await http.request(url, {
        method: options.method,
        ...(options.body === undefined ? {} : { body: options.body }),
        // A search only reads: repeating it after a lost answer creates and changes nothing.
        safeToRepeat: true,
      });
      const text = await response.text();
      try {
        return JSON.parse(text) as unknown;
      } catch (cause) {
        const page = text.trimStart().startsWith("<");
        throw new PontixError(
          page ? "upstream_unavailable" : "upstream_changed",
          page ? `EURES answered a web page instead of data while ${what}; it may be blocking automated clients. Try again later.` : `EURES's answer was not JSON while ${what}.`,
          { adapterId: ADAPTER_ID, upstreamStatus: response.status, cause },
        );
      }
    } catch (error) {
      throw explain(error, what);
    }
  }

  return {
    async search(query) {
      const request = searchRequest(query);
      const answer = await json(request.url, { method: "POST", body: request.body }, "searching vacancies");
      if (typeof answer !== "object" || answer === null || !Array.isArray((answer as { jvs?: unknown }).jvs)) throw changed("a search result");
      return parseSearch(answer, parsePage(query.page));
    },
    async offer(id, lang) {
      const language = parseLang(lang);
      const answer = await json(offerUrl(offerId(id), language), { method: "GET" }, "reading a vacancy");
      const detail = parseOffer(answer, language);
      if (detail === undefined) throw changed("a vacancy");
      return detail;
    },
    async healthcheck(): Promise<void> {
      // Nothing to prove: no account, and a request at start would load the portal for nothing.
      // Each tool reports `upstream_unavailable` or `upstream_changed` when it cannot read it.
    },
    async close(): Promise<void> {
      // Nothing is held between calls.
    },
  };
}
