import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { LOCATIONS_FIXTURE, SEARCH_FIXTURE } from "./__fixtures__/trainline.js";
import { LOCATION_CONNECTIONS, SEARCH_HEADERS, adultBirthDate, appVersionIn, createSession, locationsUrl, resultsUrl, searchBody } from "./session.js";

const search = { originId: "urn:trainline:generic:loc:6663", destinationId: "urn:trainline:generic:loc:6617", date: "2026-12-29", time: "07:30", adults: 2 };
const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;

const INTERSTITIAL = { url: "https://geo.captcha-delivery.com/interstitial/?initialCid=fake&cid=fake&t=fe&s=1" };
export const RESULTS_HTML = html(`<html><script>window.__VERSION__="4.48.33188";</script></html>`);
const ROUTES = { "/api/locations-search/": json(LOCATIONS_FIXTURE), "/api/journey-search/": json(SEARCH_FIXTURE), "/book/results": RESULTS_HTML };

const posts = (browser: ReturnType<typeof fakeBrowser>) => browser.pages.flatMap((page) => page.requests).filter((request) => request.init?.method === "POST");

describe("the requests", () => {
  it("derives a passenger who is 30 on the travel date, keeping 29 February valid", () => {
    expect(adultBirthDate("2026-12-29")).toBe("1996-12-29");
    expect(adultBirthDate("2028-02-29")).toBe("1998-02-28");
    expect(adultBirthDate("2024-02-29")).toBe("1994-02-28");
  });

  it("builds the search body the site sends, with one adult each and the departure time", () => {
    expect(searchBody(search)).toEqual({
      passengers: [{ dateOfBirth: "1996-12-29" }, { dateOfBirth: "1996-12-29" }],
      isEurope: false,
      cards: [],
      transitDefinitions: [{ direction: "outward", origin: search.originId, destination: search.destinationId, journeyDate: { type: "departAfter", time: "2026-12-29T07:30:00" } }],
      type: "single",
      maximumJourneys: 8,
      includeRealtime: true,
      applyFareDiscounts: true,
      directSearch: false,
      composition: ["through", "multiFare"],
      autoApplyCorporateCodes: false,
      origin: search.originId,
      destination: search.destinationId,
      searchSpecificRequests: { includeCheaperSlowerJourneys: true, maxSplitPoints: 2 },
    });
  });

  it("asks the location search with the site's locale and connections, and the query encoded", () => {
    const url = locationsUrl("Málaga & co");
    expect(url.startsWith("/api/locations-search/v2/search?locale=es-es&searchTerm=M%C3%A1laga%20%26%20co&connections=")).toBe(true);
    for (const connection of LOCATION_CONNECTIONS) expect(url).toContain(`connections=${connection}`);
    expect(LOCATION_CONNECTIONS).toContain("urn:trainline:connection:renfe");
  });

  it("builds the site's own results URL for the search", () => {
    const url = new URL(resultsUrl(search));
    expect(url.origin + url.pathname).toBe("https://www.thetrainline.com/book/results");
    expect(url.searchParams.get("origin")).toBe(search.originId);
    expect(url.searchParams.get("destination")).toBe(search.destinationId);
    expect(url.searchParams.get("outwardDate")).toBe("2026-12-29T07:30:00");
    expect(url.searchParams.get("outwardDateType")).toBe("departAfter");
    expect(url.searchParams.get("journeySearchType")).toBe("single");
    expect(url.searchParams.getAll("passengers[]")).toEqual(["1996-12-29", "1996-12-29"]);
    expect(url.searchParams.get("lang")).toBe("es");
    expect(resultsUrl(search)).toContain("passengers%5B%5D=1996-12-29");
    expect(resultsUrl(search)).toContain("outwardDate=2026-12-29T07%3A30%3A00");
  });
});

describe("the session", () => {
  it("searches stations in one page on the home page, GET with JSON accepted, and closes it", async () => {
    const browser = fakeBrowser(ROUTES);
    const stations = await (await createSession(contextWith(browser))).stations("madrid");

    expect(stations[0]).toMatchObject({ id: "urn:trainline:generic:loc:6663", name: "Madrid", type: "city" });
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]).toMatchObject({ url: "https://www.thetrainline.com/es", closed: true });
    expect(browser.pages[0]?.requests[0]).toMatchObject({ target: locationsUrl("madrid"), init: { method: "GET", headers: { accept: "application/json" } } });
  });

  it("searches journeys with one POST from the home page, with the site's headers and body, and closes the page", async () => {
    const browser = fakeBrowser(ROUTES);
    const { journeys } = await (await createSession(contextWith(browser))).journeys(search);

    expect(journeys).toHaveLength(4);
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]?.closed).toBe(true);
    const sent = posts(browser);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.target).toBe("/api/journey-search/");
    expect(sent[0]?.init?.headers).toEqual({ ...SEARCH_HEADERS, "x-version": "4.48.33188" });
    // The version comes from the results page, read once before the search.
    expect(browser.pages[0]?.requests[0]).toMatchObject({ target: "/book/results", init: { method: "GET" } });
    expect(JSON.parse(sent[0]?.init?.body ?? "")).toEqual(searchBody(search));
  });
});

describe("the app version", () => {
  it("reads it from the results page's HTML", () => {
    expect(appVersionIn(`<script>window.__VERSION__="4.48.33188";</script>`)).toBe("4.48.33188");
    expect(appVersionIn(`window.__VERSION__ = "be3a8cff8f373a318ed6a32fa4f61d36771c1efe"`)).toBeUndefined();
    expect(appVersionIn("<html></html>")).toBeUndefined();
  });

  it("is upstream_changed when the results page no longer names it, without a search", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/book/results": html("<html></html>") });
    await expect((await createSession(contextWith(browser))).journeys(search)).rejects.toMatchObject({ code: "upstream_changed" });
    expect(posts(browser)).toHaveLength(0);
  });

  it("maps a 429 on the results page to rate_limited and a 5xx to upstream_unavailable, without a search", async () => {
    const limited = fakeBrowser({ ...ROUTES, "/book/results": html("slow down", 429) });
    await expect((await createSession(contextWith(limited))).journeys(search)).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    const down = fakeBrowser({ ...ROUTES, "/book/results": html("<html>502</html>", 502) });
    await expect((await createSession(contextWith(down))).journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });
    expect(posts(limited)).toHaveLength(0);
    expect(posts(down)).toHaveLength(0);
  });

  it("takes a 403 on the results page for DataDome: one more try from the site's results page, then the human check", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/book/results": html("<html>Blocked</html>", 403) });
    await expect((await createSession(contextWith(browser))).journeys(search)).rejects.toMatchObject({ code: "human_check_required" });
    expect(browser.pages).toHaveLength(2);
    expect(posts(browser)).toHaveLength(0);
  });
});

describe("the human check", () => {
  it("stops with human_check_required, without a request, when the browser landed on DataDome's page, and closes it", async () => {
    for (const landed of ["https://geo.captcha-delivery.com/captcha/?initialCid=x", "https://www.thetrainline.com/es?x=captcha-delivery", "https://example.com/blocked"]) {
      const browser = fakeBrowser(ROUTES, landed);
      const error = await (await createSession(contextWith(browser))).journeys(search).catch((e: unknown) => e);

      expect(error, landed).toMatchObject({ code: "human_check_required", adapterId: "trainline" });
      expect((error as Error).message).toContain("Pontix panel");
      expect(browser.pages).toHaveLength(1);
      expect(browser.pages[0]?.requests).toEqual([]);
      expect(browser.pages[0]?.closed).toBe(true);
    }
  });

  it("after a DataDome 403 opens the site's results page and posts once more, from there", async () => {
    let answers = 0;
    const browser = fakeBrowser({ ...ROUTES, "/api/journey-search/": () => (answers++ === 0 ? json(INTERSTITIAL, 403) : json(SEARCH_FIXTURE)) });
    const { journeys } = await (await createSession(contextWith(browser))).journeys(search);

    expect(journeys).toHaveLength(4);
    expect(browser.pages).toHaveLength(2);
    expect(browser.pages[0]?.url).toBe("https://www.thetrainline.com/es");
    expect(browser.pages[1]?.url).toBe(resultsUrl(search));
    expect(browser.pages.every((page) => page.closed)).toBe(true);
    expect(posts(browser)).toHaveLength(2);
    expect(browser.pages[1]?.requests.map((request) => request.target)).toEqual(["/book/results", "/api/journey-search/"]);
  });

  it("is human_check_required after exactly two POSTs when both get the interstitial, and never sends a third", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/api/journey-search/": json(INTERSTITIAL, 403) });
    const error = await (await createSession(contextWith(browser))).journeys(search).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "human_check_required", adapterId: "trainline" });
    expect(posts(browser)).toHaveLength(2);
    expect(browser.pages).toHaveLength(2);
    expect(browser.pages.every((page) => page.closed)).toBe(true);
  });

  it("does not open the results page when the first answer is not the interstitial", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/api/journey-search/": html("<html>Blocked</html>", 403) });
    await expect((await createSession(contextWith(browser))).journeys(search)).rejects.toMatchObject({ code: "human_check_required" });
    expect(browser.pages).toHaveLength(1);
    expect(posts(browser)).toHaveLength(1);
  });

  it("takes the interstitial of a station search for the check, without a second page", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/api/locations-search/": json(INTERSTITIAL, 403) });
    await expect((await createSession(contextWith(browser))).stations("madrid")).rejects.toMatchObject({ code: "human_check_required" });
    expect(browser.pages).toHaveLength(1);
  });

  it("does not take a 403 with another JSON body for the interstitial", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/api/journey-search/": json({ url: "https://example.com/forbidden" }, 403) });
    await expect((await createSession(contextWith(browser))).journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 403 });
    expect(browser.pages).toHaveLength(1);
  });

  it("stops with human_check_required when an answer is HTML below 500, and calls an HTML 5xx unavailable", async () => {
    for (const status of [200, 403]) {
      const browser = fakeBrowser({ ...ROUTES, "/api/locations-search/": html("<!DOCTYPE html><title>Blocked</title>", status) });
      await expect((await createSession(contextWith(browser))).stations("madrid")).rejects.toMatchObject({ code: "human_check_required" });
      expect(browser.pages[0]?.closed).toBe(true);
    }
    const outage = fakeBrowser({ ...ROUTES, "/api/locations-search/": html("<html>502</html>", 502) });
    await expect((await createSession(contextWith(outage))).stations("madrid")).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });
  });
});

describe("errors", () => {
  it("says a browser is needed when there is none", async () => {
    const error = await (await createSession(contextWith())).journeys(search).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_supported", adapterId: "trainline" });
    expect((error as Error).message).toContain("PONTIX_LOGIN_CDP_URL");
  });

  it("maps 429 to rate_limited and other non-2xx JSON, such as the 400 of a location search the site would refuse, to upstream_unavailable", async () => {
    const limited = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/api/journey-search/": json({ error: "slow down" }, 429) })));
    await expect(limited.journeys(search)).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });

    const refused = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/api/locations-search/": json({ error: "bad request" }, 400) })));
    await expect(refused.stations("madrid")).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 400 });
  });

  it("reports a plain-text non-JSON answer as unavailable, and a changed shape as upstream_changed", async () => {
    const plain = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/api/locations-search/": { status: 502, contentType: "text/plain", text: "Bad gateway" } })));
    await expect(plain.stations("madrid")).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });

    const changed = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/api/journey-search/": json({ data: { journeySearch: "x" } }) })));
    await expect(changed.journeys(search)).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("reports a browser that throws as unavailable and still closes the page", async () => {
    const browser = fakeBrowser(ROUTES);
    const open = browser.host.open.bind(browser.host);
    const failing = { open: async (url: string) => Object.assign(await open(url), { fetch: async () => Promise.reject(new Error("tab crashed")) }) };
    const session = await createSession({ browser: failing } as unknown as AdapterContext);
    await expect(session.stations("madrid")).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("has a healthcheck and a close that do nothing", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await session.healthcheck();
    await session.close();
    expect(browser.pages).toEqual([]);
  });
});
