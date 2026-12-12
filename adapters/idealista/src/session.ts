import { PontixError, type AdapterContext, type AdapterSession, type BrowserPage } from "@pontix/core/adapter";
import { ADAPTER_ID, HOME, SITE } from "./ids.js";
import { parseListingDetail, parseListingPage } from "./parse.js";
import type { ListingDetail, ListingPage, SearchQuery } from "./shapes.js";
import { listingPath, searchPath } from "./urls.js";

export interface IdealistaSession extends AdapterSession {
  search(query: SearchQuery): Promise<ListingPage>;
  listing(id: string): Promise<ListingDetail>;
}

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
      "idealista is asking to confirm you are human. Open the Pontix panel, press \"Confirm you're human\" on the idealista card, pass the check in the browser it opens, then ask again.",
      { adapterId: ADAPTER_ID },
    );
  }
}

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

/** What a DataDome or Cloudflare block page carries, and idealista's own pages do not (none of the captured pages mention any of it). */
const BLOCK_PAGE = /captcha-delivery\.com|datadome|cf-chl|cdn-cgi\/challenge-platform|Just a moment\.\.\.|Attention Required! \| Cloudflare|Checking your browser/i;

/** Larger than any DataDome or Cloudflare block page, smaller than any idealista page. */
const BLOCK_PAGE_MAX_BYTES = 40_000;

const looksLikeHtml = (text: string, contentType: string | null): boolean => (contentType ?? "").includes("html") || text.trimStart().startsWith("<");

/** One page of the real browser on idealista.com. */
class IdealistaPage {
  constructor(private readonly page: BrowserPage) {}

  /** Throws `human_check_required` when the browser landed on the site's check instead of the home page. */
  prepare(): void {
    if (onCheck(this.page.url)) throw new HumanCheck();
  }

  /** One same-origin GET for a page of HTML, checked: the HTML, or the error that says why not. */
  async html(path: string, what: string): Promise<string> {
    const result = await this.page.fetch(path, { method: "GET", headers: HTML_HEADERS });
    if (result.status === 429) {
      throw new PontixError("rate_limited", `idealista is limiting requests (while ${what}). Try again in a few minutes.`, { adapterId: ADAPTER_ID, upstreamStatus: 429 });
    }
    if (result.status >= 500) throw unavailable(`idealista answered HTTP ${result.status} while ${what}.`, result.status);
    const html = looksLikeHtml(result.text, result.contentType);
    // A block is the site's human check again. A 403 that is not recognisably one is the site refusing, not asking.
    // A real page may load a protection script too, so a 200 counts as a block only when it is small like a block page
    // (idealista's own pages weigh well over 100 KB).
    const blockSized = result.status !== 200 || result.text.length < BLOCK_PAGE_MAX_BYTES;
    if (html && blockSized && BLOCK_PAGE.test(result.text) && !/<article\b[^>]*data-element-id/.test(result.text)) throw new HumanCheck();
    if (result.status === 404 || result.status === 410) {
      throw new PontixError("invalid_input", `idealista has no page for that (while ${what}): the location slug or the listing id does not exist, or the listing is no longer online.`, {
        adapterId: ADAPTER_ID,
        upstreamStatus: result.status,
      });
    }
    if (result.status < 200 || result.status >= 300) throw unavailable(`idealista answered HTTP ${result.status} while ${what}.`, result.status);
    if (!html) throw unavailable(`idealista did not answer a web page while ${what}.`, result.status);
    return result.text;
  }

  close(): Promise<void> {
    return this.page.close();
  }
}

export async function createSession(context: AdapterContext): Promise<IdealistaSession> {
  /** Opens a page on the home page, runs `use`, and closes the page whatever happens. */
  async function withPage<T>(use: (page: IdealistaPage) => Promise<T>): Promise<T> {
    const browser = context.browser;
    if (browser === undefined) {
      throw new PontixError(
        "not_supported",
        "idealista only answers a real browser, and none is configured. Set PONTIX_LOGIN_CDP_URL (the compose `browser` service).",
        { adapterId: ADAPTER_ID },
      );
    }
    let page: IdealistaPage | undefined;
    try {
      page = new IdealistaPage(await browser.open(HOME));
      page.prepare();
      return await use(page);
    } catch (error) {
      if (error instanceof PontixError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw unavailable(`idealista could not be reached through the browser: ${reason}`);
    } finally {
      // A failed close must never replace the answer or the original error.
      await page?.close().catch(() => undefined);
    }
  }

  return {
    async search(query) {
      const html = await withPage((page) => page.html(searchPath(query), "searching listings"));
      return parseListingPage(html, query.page);
    },
    async listing(id) {
      const html = await withPage((page) => page.html(listingPath(id), "reading a listing"));
      return parseListingDetail(html, id);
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
