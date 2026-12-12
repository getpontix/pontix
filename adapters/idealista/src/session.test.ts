import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { DETAIL_HTML, RENT_PAGE_HTML, SALE_PAGE_HTML } from "./__fixtures__/idealista.js";
import { createSession } from "./session.js";

const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;
const query = { operation: "rent", location: "madrid-madrid", maxPrice: 1500, page: 1 } as const;
const code = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
  } catch (error) {
    return (error as { code?: string }).code ?? "other";
  }
  return undefined;
};

const DATADOME_PAGE = `<html><head><title>idealista.com</title></head><body><script>var dd={'host':'geo.captcha-delivery.com'}</script><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=x"></iframe></body></html>`;
const CLOUDFLARE_PAGE = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>";

describe("the session", () => {
  it("opens the home page, then reads one search page with one same-origin GET that accepts HTML, and closes the page", async () => {
    const browser = fakeBrowser({ "/alquiler-viviendas/": html(RENT_PAGE_HTML) });
    const result = await (await createSession(contextWith(browser))).search(query);

    expect(result.total).toBe(2455);
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]?.url).toBe("https://www.idealista.com/");
    expect(browser.pages[0]?.requests).toEqual([
      { target: "/alquiler-viviendas/madrid-madrid/con-precio-hasta_1500/", init: { method: "GET", headers: { accept: "text/html" } } },
    ]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("asks for the page of the search and for the filters in its path", async () => {
    const browser = fakeBrowser({ "/venta-viviendas/": html(SALE_PAGE_HTML) });
    await (await createSession(contextWith(browser))).search({ operation: "sale", location: "valencia-valencia", bedrooms: 3, page: 2 });
    expect(browser.pages[0]?.requests[0]?.target).toBe("/venta-viviendas/valencia-valencia/con-de-tres-dormitorios/pagina-2.htm");
  });

  it("reads one listing with one GET of its path", async () => {
    const browser = fakeBrowser({ "/inmueble/": html(DETAIL_HTML) });
    const detail = await (await createSession(contextWith(browser))).listing("113294207");
    expect(detail.priceEur).toBe(1200);
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]?.requests.map((request) => request.target)).toEqual(["/inmueble/113294207/"]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("says not_supported without a browser", async () => {
    expect(await code(async () => (await createSession(contextWith())).search(query))).toBe("not_supported");
  });
});

describe("the human check", () => {
  it("is asked for when the page landed on the site's check, or off the site", async () => {
    for (const landed of ["https://geo.captcha-delivery.com/captcha/?x=1", "https://www.idealista.com/captcha-delivery/x", "https://example.com/"]) {
      const browser = fakeBrowser({}, landed);
      expect(await code(async () => (await createSession(contextWith(browser))).search(query)), landed).toBe("human_check_required");
      expect(browser.pages[0]?.requests, landed).toEqual([]);
      expect(browser.pages[0]?.closed, landed).toBe(true);
    }
  });

  it("is asked for on an HTML 403 that is a DataDome or Cloudflare block, for a search and for a listing", async () => {
    for (const block of [DATADOME_PAGE, CLOUDFLARE_PAGE]) {
      const browser = fakeBrowser({ "/": html(block, 403) });
      const session = await createSession(contextWith(browser));
      expect(await code(() => session.search(query))).toBe("human_check_required");
      expect(await code(() => session.listing("1"))).toBe("human_check_required");
    }
  });

  it("is asked for when a block page comes with a 200 where the results belong", async () => {
    const browser = fakeBrowser({ "/": html(DATADOME_PAGE) });
    expect(await code(async () => (await createSession(contextWith(browser))).search(query))).toBe("human_check_required");
  });

  it("is not taken from a full page that loads a protection script", async () => {
    // A real detail page weighs well over 100 KB, and may carry the DataDome tag like any protected site.
    const padded = DETAIL_HTML.replace("</body>", `<script src="https://js.datadome.co/tags.js"></script>${"<!-- -->".repeat(6000)}</body>`);
    const browser = fakeBrowser({ "/inmueble/": html(padded) });
    await expect((await createSession(contextWith(browser))).listing("113294207")).resolves.toMatchObject({ id: "113294207" });
  });

  it("is not guessed from a 403 that does not look like a block", async () => {
    const browser = fakeBrowser({ "/": html("<html><body>Forbidden</body></html>", 403) });
    const err = await (async () => (await createSession(contextWith(browser))).search(query))().catch((error: unknown) => error as { code: string; upstreamStatus?: number });
    expect(err).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 403 });
  });
});

describe("upstream errors", () => {
  it("maps 429 to rate_limited and 5xx to upstream_unavailable, with the status", async () => {
    const limited = fakeBrowser({ "/": html("", 429) });
    expect(await (async () => (await createSession(contextWith(limited))).search(query))().catch((error: unknown) => error)).toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    for (const status of [500, 502, 503]) {
      const down = fakeBrowser({ "/": html("<html>down</html>", status) });
      expect(await (async () => (await createSession(contextWith(down))).listing("1"))().catch((error: unknown) => error), String(status)).toMatchObject({
        code: "upstream_unavailable",
        upstreamStatus: status,
      });
    }
  });

  it("maps a missing page to invalid_input: the slug or the id does not exist", async () => {
    const gone = fakeBrowser({ "/": html("<html>nope</html>", 404) });
    expect(await code(async () => (await createSession(contextWith(gone))).listing("1"))).toBe("invalid_input");
    const none = fakeBrowser({});
    expect(await code(async () => (await createSession(contextWith(none))).search(query))).toBe("invalid_input");
  });

  it("maps a non-HTML answer to upstream_unavailable", async () => {
    const browser = fakeBrowser({ "/": json({ not: "html" }) });
    expect(await code(async () => (await createSession(contextWith(browser))).search(query))).toBe("upstream_unavailable");
  });

  it("maps markup that lost its cards or its title to upstream_changed", async () => {
    const changed = fakeBrowser({ "/alquiler-viviendas/": html("<html><body><h1>Algo distinto</h1></body></html>") });
    expect(await code(async () => (await createSession(contextWith(changed))).search(query))).toBe("upstream_changed");
    const detail = fakeBrowser({ "/inmueble/": html("<html><body>Algo distinto</body></html>") });
    expect(await code(async () => (await createSession(contextWith(detail))).listing("1"))).toBe("upstream_changed");
  });

  it("wraps a browser failure as upstream_unavailable and still closes the page", async () => {
    const browser = fakeBrowser({});
    const original = browser.host.open.bind(browser.host);
    browser.host.open = async (url) => {
      const page = await original(url);
      return { ...page, url: page.url, fetch: async () => Promise.reject(new Error("target closed")), close: page.close };
    };
    expect(await code(async () => (await createSession(contextWith(browser))).search(query))).toBe("upstream_unavailable");
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("has nothing to prove at healthcheck and nothing to close", async () => {
    const session = await createSession(contextWith());
    await expect(session.healthcheck?.()).resolves.toBeUndefined();
    await expect(session.close?.()).resolves.toBeUndefined();
  });
});
