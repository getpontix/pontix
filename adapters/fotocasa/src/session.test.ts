import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOT_FOUND_HTML, RENT_DETAIL_HTML, RENT_PAGE_HTML, SALE_DETAIL_HTML, SALE_PAGE_HTML } from "./__fixtures__/fotocasa.js";
import adapter from "./index.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store")), list: () => Promise.reject(new Error("no file store")), open: () => Promise.reject(new Error("no file store")) },
  };
}

const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

/** A fake site: answers by path, and records what it was asked. */
function site(routes: Record<string, () => Response>) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    const { pathname } = new URL(url);
    const handler = routes[pathname];
    return handler === undefined ? html("not found", 404) : handler();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const RENT_SEARCH = "/es/alquiler/viviendas/madrid-capital/todas-las-zonas/l";
const query = { operation: "rent", location: "madrid-capital", zone: "todas-las-zonas", page: 1 } as const;

describe("the session", () => {
  it("asks for the search page with the filters in the query, says what it is, and sends no cookie or credential", async () => {
    const fetchMock = site({ [RENT_SEARCH]: () => html(RENT_PAGE_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const page = await session.search({ ...query, maxPrice: 1200, minRooms: 2 });

    expect(page.total).toBe(170);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://www.fotocasa.es${RENT_SEARCH}?maxPrice=1200&minRooms=2`);
    const headers = init.headers as Record<string, string>;
    expect(headers["accept-language"]).toContain("es-ES");
    expect(headers["user-agent"]).toContain("pontix-fotocasa");
    expect(headers["user-agent"]).not.toMatch(/Chrome|Safari|Firefox/);
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("makes one request per call: one page of results", async () => {
    const fetchMock = site({ "/es/comprar/viviendas/valencia-capital/todas-las-zonas/l/2": () => html(SALE_PAGE_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await session.search({ ...query, operation: "sale", location: "valencia-capital", page: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads a listing under the operation it is given, in one request", async () => {
    const fetchMock = site({ "/es/comprar/vivienda/espana/anuncio/190394890/d": () => html(SALE_DETAIL_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    expect(await session.listing("190394890", "sale")).toMatchObject({ id: "190394890", operation: "sale" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("without an operation, tries rent and then sale, and gives null when the id is under neither", async () => {
    const fetchMock = site({
      "/es/alquiler/vivienda/espana/anuncio/190394890/d": () => html(NOT_FOUND_HTML),
      "/es/comprar/vivienda/espana/anuncio/190394890/d": () => html(SALE_DETAIL_HTML),
      "/es/alquiler/vivienda/espana/anuncio/1/d": () => html(NOT_FOUND_HTML),
      "/es/comprar/vivienda/espana/anuncio/1/d": () => html(NOT_FOUND_HTML),
      "/es/alquiler/vivienda/espana/anuncio/190570056/d": () => html(RENT_DETAIL_HTML),
    });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    expect(await session.listing("190394890")).toMatchObject({ operation: "sale" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await session.listing("190570056")).toMatchObject({ operation: "rent" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await session.listing("1")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("answers 404 and 410 as invalid_input: the place does not exist or the listing is gone", async () => {
    for (const status of [404, 410]) {
      vi.stubGlobal("fetch", site({ [RENT_SEARCH]: () => html("gone", status) }));
      const session = await adapter.createSession(context());
      await expect(session.search(query), String(status)).rejects.toMatchObject({ code: "invalid_input", upstreamStatus: status });
    }
  });

  it("answers 429 as rate_limited, after the shared client's own retries", async () => {
    vi.useFakeTimers();
    const fetchMock = site({ [RENT_SEARCH]: () => html("slow down", 429) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const outcome = expect(session.search(query)).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers 5xx as upstream_unavailable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", site({ [RENT_SEARCH]: () => html("boom", 503) }));
    const session = await adapter.createSession(context());
    const outcome = expect(session.search(query)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers a 403 as the site refusing, not as a credential to fix", async () => {
    vi.stubGlobal("fetch", site({ [RENT_SEARCH]: () => html("forbidden", 403) }));
    const session = await adapter.createSession(context());
    await expect(session.search(query)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 403 });
  });

  it("answers a non-page as upstream_unavailable, and a page whose data changed as upstream_changed", async () => {
    vi.stubGlobal("fetch", site({ [RENT_SEARCH]: () => new Response('{"error":1}', { status: 200, headers: { "content-type": "application/json" } }) }));
    await expect((await adapter.createSession(context())).search(query)).rejects.toMatchObject({ code: "upstream_unavailable" });

    vi.stubGlobal("fetch", site({ [RENT_SEARCH]: () => html("<html><body>a redesigned page</body></html>") }));
    await expect((await adapter.createSession(context())).search(query)).rejects.toMatchObject({ code: "upstream_changed" });

    vi.stubGlobal("fetch", site({ "/es/alquiler/vivienda/espana/anuncio/190570056/d": () => html('<script id="__initial_props__">{"realEstate":{}}</script>') }));
    await expect((await adapter.createSession(context())).listing("190570056", "rent")).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("starts without touching the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await session.healthcheck?.();
    await session.close();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
