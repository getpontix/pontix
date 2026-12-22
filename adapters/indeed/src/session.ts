import { PontixError, type AdapterContext, type AdapterSession, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, ORIGIN } from "./ids.js";
import { pageKind } from "./page.js";
import { parseOffer, parseSearch } from "./parse.js";
import type { Offer, SearchPage, SearchQuery } from "./shapes.js";
import { offerPath, parseJobkey, searchPath } from "./urls.js";

export interface IndeedSession extends AdapterSession {
  /** The first page of one search: the only page a visitor without an account gets. */
  search(query: SearchQuery): Promise<SearchPage>;
  /** One offer by its job key, or by an Indeed link that holds it. */
  offer(keyOrLink: string): Promise<Offer>;
}

const HOME = `${ORIGIN}/`;
const HTML_HEADERS: Readonly<Record<string, string>> = { accept: "text/html" };

function unavailable(message: string, status?: number): PontixError {
  return new PontixError("upstream_unavailable", message, { adapterId: ADAPTER_ID, ...(status === undefined ? {} : { upstreamStatus: status }) });
}

/**
 * The check came back: the owner has to pass it again, in the panel. Never retried by the connector, never worked around.
 */
export class HumanCheck extends PontixError {
  constructor() {
    super(
      "human_check_required",
      "Indeed is asking to confirm you are human. Open the Pontix panel, press \"Confirm you're human\" on the Indeed card, pass the check in the browser it opens, then ask again.",
      { adapterId: ADAPTER_ID },
    );
  }
}

/**
 * Indeed asked the visitor to sign in (the bot detection, the wall after the first page, a refusal). There is no kind
 * for "a visitor was turned away", and `auth_required` would send the owner to look for a credential that does not
 * exist, so it is `upstream_unavailable`, with the reason in the message.
 */
function signInRequired(what: string, status?: number): PontixError {
  return unavailable(
    `Indeed asked to sign in while ${what}, and this connector works anonymously only. Try again later, or narrow the search; the pages after the first one always need an account.`,
    status,
  );
}

const changed = (what: string): PontixError =>
  new PontixError("upstream_changed", `Indeed's answer no longer has the shape of ${what}, so it cannot be read reliably. The site probably changed; report this.`, { adapterId: ADAPTER_ID });

const looksLikeHtml = (text: string, contentType: string | null): boolean => (contentType ?? "").includes("html") || text.trimStart().startsWith("<");

/** Whether the page the browser landed on is still the site's own. */
function onSite(url: string): boolean {
  try {
    return new URL(url, HOME).host === new URL(ORIGIN).host;
  } catch {
    return false;
  }
}

/** One page of the real browser on es.indeed.com. */
class IndeedPage {
  constructor(private readonly page: BrowserPage) {}

  /** Throws `human_check_required` when the browser landed off the site instead of on the home page. */
  prepare(): void {
    if (!onSite(this.page.url)) throw new HumanCheck();
  }

  /** One same-origin GET for a page that carries the site's data: its HTML, or the error that says why not. */
  async html(path: string, what: string): Promise<string> {
    let result;
    try {
      result = await this.page.fetch(path, { method: "GET", headers: HTML_HEADERS });
    } catch (error) {
      // Indeed sends a visitor it wants signed in to secure.indeed.com, a redirect a same-origin fetch cannot
      // follow: the browser reports only "Failed to fetch". Any other failure keeps its own reason.
      if (error instanceof PontixError) throw error;
      const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
      if (/failed to fetch/i.test(reason)) throw signInRequired(what);
      throw unavailable(`The browser could not load Indeed while ${what}: ${reason}.`);
    }
    if (result.status === 429) {
      throw new PontixError("rate_limited", `Indeed is limiting requests (while ${what}). Try again in a few minutes.`, { adapterId: ADAPTER_ID, upstreamStatus: 429 });
    }
    if (result.status >= 500 && !looksLikeHtml(result.text, result.contentType)) throw unavailable(`Indeed answered HTTP ${result.status} while ${what}.`, result.status);
    const html = looksLikeHtml(result.text, result.contentType);
    const kind = html ? pageKind(result.text) : "unknown";
    // Cloudflare answers its check with a 403 or 503: the status says nothing, the page does.
    if (kind === "challenge") throw new HumanCheck();
    if (result.status >= 500) throw unavailable(`Indeed answered HTTP ${result.status} while ${what}.`, result.status);
    if (kind === "signin" || result.status === 401 || result.status === 403) throw signInRequired(what, result.status === 401 || result.status === 403 ? result.status : undefined);
    if (result.status === 404 || result.status === 410) {
      throw new PontixError("invalid_input", `Indeed has no page for that (while ${what}): the offer is no longer online, or the key is wrong.`, { adapterId: ADAPTER_ID, upstreamStatus: result.status });
    }
    if (result.status < 200 || result.status >= 300) throw unavailable(`Indeed answered HTTP ${result.status} while ${what}.`, result.status);
    if (!html) throw unavailable(`Indeed did not answer a web page while ${what}.`, result.status);
    if (kind !== "results") throw changed("a results page");
    return result.text;
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

export async function createSession(context: AdapterContext): Promise<IndeedSession> {
  /** Opens a page on the home page, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: IndeedPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "Indeed only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: IndeedPage | undefined;
    try {
      page = new IndeedPage(await browser.open(HOME));
      page.prepare();
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      if (error instanceof PontixError) throw error;
      const reason = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
      throw unavailable(`Indeed could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  return {
    async search(query) {
      // Built first: a search that cannot be asked is refused before a browser page is opened.
      const path = searchPath(query);
      return parseSearch(await withPage((page) => page.html(path, "searching offers")));
    },
    async offer(keyOrLink) {
      const key = parseJobkey(keyOrLink);
      const path = offerPath(key);
      const offer = parseOffer(await withPage((page) => page.html(path, "reading an offer")), key);
      if (offer === undefined) {
        throw new PontixError("invalid_input", "Indeed has no offer for that key: it is no longer online, or the key is wrong.", { adapterId: ADAPTER_ID });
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
