import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FORBIDDEN, OFFER_ANSWER, SEARCH_ANSWER } from "./__fixtures__/eures.js";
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

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const text = (body: string, status = 200, type = "text/html") => new Response(body, { status, headers: { "content-type": type } });

/** A fake portal: answers by method and path, and records what it was asked. */
function portal(routes: Record<string, () => Response>) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes[`${init?.method ?? "GET"} ${new URL(url).pathname}`];
    return handler === undefined ? text("not found", 404) : handler();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const SEARCH = "POST /eures/api/jv-searchengine/public/jv-search/search";
const OFFER_ID = SEARCH_ANSWER.jvs[0]?.id as string;
const OFFER = `GET /eures/api/jv-searchengine/public/jv/id/${OFFER_ID}`;

describe("the session", () => {
  it("POSTs the search as JSON, says what it is, and sends no cookie or credential", async () => {
    const fetchMock = portal({ [SEARCH]: () => json(SEARCH_ANSWER) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const page = await session.search({ keyword: "developer", country: "de", schedule: "fulltime", page: 2 });

    expect(page.offers.length).toBeGreaterThan(0);
    expect(page.page).toBe(2);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://europa.eu/eures/api/jv-searchengine/public/jv-search/search");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["content-type"]).toContain("application/json");
    expect(headers["user-agent"]).toBe("pontix-eures (personal read-only client; +https://pontix.dev)");
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
    expect(JSON.parse(init.body as string)).toMatchObject({
      page: 2,
      keywords: [{ keyword: "developer", specificSearchCode: "EVERYWHERE" }],
      locationCodes: ["de"],
      positionScheduleCodes: ["fulltime"],
    });
  });

  it("reads one vacancy with a GET in the language asked for, and never returns a recruiter's contact", async () => {
    const fetchMock = portal({ [OFFER]: () => json(OFFER_ANSWER) });
    vi.stubGlobal("fetch", fetchMock);
    const detail = await (await adapter.createSession(context())).offer(OFFER_ID, "de");
    expect(detail.title).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toContain(`/jv/id/${OFFER_ID}?lang=de`);
    const out = JSON.stringify(detail);
    for (const secret of [...FORBIDDEN.personContacts, ...FORBIDDEN.freeText]) expect(out, secret).not.toContain(secret);
  });

  it("refuses a bad id, country or page before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await expect(session.offer("../admin")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(session.search({ country: "spain" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(session.search({ page: 0 })).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 404 and 410 as invalid_input: the vacancy is gone", async () => {
    for (const status of [404, 410]) {
      vi.stubGlobal("fetch", portal({ [OFFER]: () => text("gone", status) }));
      await expect((await adapter.createSession(context())).offer(OFFER_ID), String(status)).rejects.toMatchObject({ code: "invalid_input", upstreamStatus: status });
    }
  });

  it("answers 429 as rate_limited, after the shared client's own retries", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => text("slow down", 429) }));
    const outcome = expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers 5xx as upstream_unavailable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => text("boom", 503) }));
    const outcome = expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
    await vi.runAllTimersAsync();
    await outcome;
  });

  it("answers a 403 as the portal refusing, not as a credential to fix", async () => {
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => text("forbidden", 403) }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 403 });
  });

  it("answers a web page where data was expected as upstream_unavailable, and other non-JSON as upstream_changed", async () => {
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => text("<html><body>please wait</body></html>") }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_unavailable" });

    vi.stubGlobal("fetch", portal({ [SEARCH]: () => text("not json at all", 200, "text/plain") }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("answers a JSON that is not a search result, or not a vacancy, as upstream_changed", async () => {
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => json({ results: [] }) }));
    await expect((await adapter.createSession(context())).search({})).rejects.toMatchObject({ code: "upstream_changed" });

    vi.stubGlobal("fetch", portal({ [OFFER]: () => json({ id: OFFER_ID }) }));
    await expect((await adapter.createSession(context())).offer(OFFER_ID)).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("reads an empty result as no vacancies", async () => {
    vi.stubGlobal("fetch", portal({ [SEARCH]: () => json({ numberRecords: 0, jvs: [] }) }));
    const page = await (await adapter.createSession(context())).search({ keyword: "zzzz" });
    expect(page).toMatchObject({ offers: [], hasNextPage: false });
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
