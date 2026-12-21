import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PAGE_HTML, OFFER_PAGE_HTML, OFFER_URL, SEARCH_PAGE_HTML } from "./__fixtures__/tecnoempleo.js";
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

const SEARCH = "/ofertas-trabajo/";
const OFFER_PATH = new URL(OFFER_URL).pathname;
const OFFER_ID = OFFER_URL.split("rf-")[1] as string;

describe("the session", () => {
  it("asks for the search page with the filters in the query, says what it is, and sends no cookie or credential", async () => {
    const fetchMock = site({ [SEARCH]: () => html(SEARCH_PAGE_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const page = await session.search({ keyword: "react", province: "Madrid", remote: "remote", experience: "3-5y", page: 2 });

    expect(page.offers.length).toBeGreaterThan(0);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.tecnoempleo.com/ofertas-trabajo/?te=react&pr=,263,&en_remoto=,1,&ex=,6,&pagina=2");
    const headers = init.headers as Record<string, string>;
    expect(headers["accept-language"]).toContain("es-ES");
    expect(headers["user-agent"]).toContain("pontix-tecnoempleo");
    expect(headers["user-agent"]).not.toMatch(/Chrome|Safari|Firefox/);
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("makes one request per search, and reads an empty results page as no offers", async () => {
    const fetchMock = site({ [SEARCH]: () => html(EMPTY_PAGE_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const page = await (await adapter.createSession(context())).search({ keyword: "cobol" });
    expect(page).toEqual({ offers: [], hasNextPage: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads an offer from its URL in one request", async () => {
    const fetchMock = site({ [OFFER_PATH]: () => html(OFFER_PAGE_HTML) });
    vi.stubGlobal("fetch", fetchMock);
    const detail = await (await adapter.createSession(context())).offer(OFFER_URL);
    expect(detail.title).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a bare id, with the way out, before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    for (const bare of [OFFER_ID, `rf-${OFFER_ID}`]) {
      await expect(session.offer(bare), bare).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("pass the offer URL from tecnoempleo_search_offers") });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a URL on another host before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await expect(session.offer(`https://www.tecnoempleo.com.evil.test/x/y/rf-${OFFER_ID}`)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(session.search({ province: "Atlantis" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 404 and 410 as invalid_input: the offer is gone", async () => {
    for (const status of [404, 410]) {
      vi.stubGlobal("fetch", site({ [OFFER_PATH]: () => html("gone", status) }));
      await expect((await adapter.createSession(context())).offer(OFFER_URL), String(status)).rejects.toMatchObject({ code: "invalid_input", upstreamStatus: status });
    }
  });

  it("answers 429 as rate_limited, after the shared client's own retries", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", site({ [SEARCH]: () => html("slow down", 429) }));
    const session = await adapter.createSession(context());
    const outcome = expect(session.search({})).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers 5xx as upstream_unavailable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", site({ [SEARCH]: () => html("boom", 503) }));
    const session = await adapter.createSession(context());
    const outcome = expect(session.search({})).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers a 403 as the site refusing, not as a credential to fix", async () => {
    vi.stubGlobal("fetch", site({ [SEARCH]: () => html("forbidden", 403) }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 403 });
  });

  it("reports a bot check as an error on a 200, and does not ask again", async () => {
    const challenge = '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
    const fetchMock = site({ [SEARCH]: () => html(challenge) });
    vi.stubGlobal("fetch", fetchMock);
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable", message: expect.stringContaining("bot check") });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads a normal page that carries Cloudflare's JavaScript detection script", async () => {
    const withDetection = SEARCH_PAGE_HTML.replace(
      "</body>",
      "<script>(function(){var u='/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=a6d6754648def44';})();</script></body>",
    );
    expect(withDetection).toContain("challenge-platform/scripts/jsd");
    vi.stubGlobal("fetch", site({ [SEARCH]: () => html(withDetection) }));
    const result = await (await adapter.createSession(context())).search({});
    expect(result.offers.length).toBeGreaterThan(0);
  });

  it("answers a non-page as upstream_unavailable, and a page whose markup changed as upstream_changed", async () => {
    vi.stubGlobal("fetch", site({ [SEARCH]: () => new Response('{"error":1}', { status: 200, headers: { "content-type": "application/json" } }) }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable" });

    vi.stubGlobal("fetch", site({ [SEARCH]: () => html("<html><body>a redesigned page</body></html>") }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_changed" });

    vi.stubGlobal("fetch", site({ [OFFER_PATH]: () => html("<html><body>no posting here</body></html>") }));
    await expect((await adapter.createSession(context())).offer(OFFER_URL)).rejects.toMatchObject({ code: "upstream_changed" });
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
