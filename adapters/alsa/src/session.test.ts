import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { DESTINATIONS_FIXTURE, HOME_HTML_FIXTURE, JOURNEYS_FIXTURE, ORIGINS_FIXTURE, PACKAGES_FIXTURE } from "./__fixtures__/alsa.js";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { createSession, journeyListPath, packagesPath, searchPath, stationsPath } from "./session.js";

const search = { originId: "425", destinationId: "5555", date: "2026-12-12", adults: 2 };
const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;

const ROUTES = {
  GetOriginsResourceCommand: { status: 200, contentType: "application/text", text: JSON.stringify(ORIGINS_FIXTURE) },
  GetDestinationsResourceCommand: json(DESTINATIONS_FIXTURE),
  SearchJourneysAction: html("<html>search</html>"),
  GetJourneyListResource: json(JOURNEYS_FIXTURE),
  GetPackageFaresResource: json(PACKAGES_FIXTURE),
  "/": html(HOME_HTML_FIXTURE),
};

describe("the paths", () => {
  it("lists origins, and destinations with the origin's id", () => {
    expect(stationsPath()).toContain("p_p_resource_id=GetOriginsResourceCommand&p_p_cacheability=cacheLevelPage&usualStations=false");
    expect(stationsPath()).not.toContain("originStationId");
    expect(stationsPath("425")).toContain("GetDestinationsResourceCommand");
    expect(stationsPath("425")).toMatch(/&originStationId=425$/);
  });

  it("starts a search with the token, the stations, the date as DD/MM/YYYY and the passengers", () => {
    const path = searchPath(search, "testToken1");
    expect(path).toContain("SearchJourneysAction&p_auth=testToken1&alsaspam=");
    expect(path).toContain("originStationId=425&destinationStationId=5555");
    expect(path).toContain("departureDate=12%2F12%2F2026&returnDate=&seats=2");
    expect(path).toContain("travelType=OUTWARD&employee=false&passengerType-1=2");
  });

  it("asks for the journey list and a journey's packages", () => {
    expect(journeyListPath()).toContain("GetJourneyListResource&p_p_cacheability=cacheLevelPage&journeyDirection=I");
    expect(packagesPath(3)).toContain("GetPackageFaresResource&p_p_cacheability=cacheLevelPage&journeyIndex=3&journeyDirection=I");
  });
});

describe("the session", () => {
  it("lists stations in one page that it closes, and keeps the list for the next call", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));

    expect((await session.stations()).map((s) => s.id)).toEqual(["425", "90155", "90365"]);
    await session.stations();
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]).toMatchObject({ url: "https://www.alsa.es/", closed: true });
    expect(browser.pages[0]?.paths).toHaveLength(1);

    await session.stations("425");
    expect(browser.pages).toHaveLength(2);
  });

  it("searches in one page: the home page, the search, then the list", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));

    const journeys = await session.journeys(search);

    expect(journeys).toHaveLength(3);
    expect(browser.pages).toHaveLength(1);
    const paths = browser.pages[0]?.paths ?? [];
    expect(paths[0]).toBe("/");
    expect(paths[1]).toBe(searchPath(search, "testToken1"));
    expect(paths[2]).toBe(journeyListPath());
    expect(paths).toHaveLength(3);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("re-runs the search and lists the journeys before asking for the packages of a journey", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));

    const packages = await session.farePackages(search, 2);

    expect(packages).toHaveLength(3);
    expect(browser.pages[0]?.paths).toEqual(["/", searchPath(search, "testToken1"), journeyListPath(), packagesPath(2)]);
  });

  it("refuses a journey index the search did not return, without asking for packages", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await expect(session.farePackages(search, 1)).rejects.toMatchObject({ code: "invalid_input" });
    expect(browser.pages[0]?.paths).toEqual(["/", searchPath(search, "testToken1"), journeyListPath()]);
  });

  it("maps an empty packages body to upstream_unavailable", async () => {
    const session = await createSession(contextWith(fakeBrowser({ ...ROUTES, GetPackageFaresResource: html("") })));
    await expect(session.farePackages(search, 2)).rejects.toMatchObject({ code: "upstream_unavailable" });
  });

  it("says a browser is needed when there is none", async () => {
    const session = await createSession(contextWith());
    const error = await session.journeys(search).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_supported", adapterId: "alsa" });
    expect((error as Error).message).toContain("PONTIX_LOGIN_CDP_URL");
  });

  it("reports a challenge page instead of JSON as upstream_unavailable, and closes the page", async () => {
    const browser = fakeBrowser({ ...ROUTES, GetOriginsResourceCommand: html('<script src="/_Incapsula_Resource?x=1"></script>') });
    const session = await createSession(contextWith(browser));
    const error = await session.stations().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "upstream_unavailable" });
    expect((error as Error).message).toContain("bot protection");
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("maps HTTP statuses: 429 is rate limited, anything else not 200 is upstream_unavailable", async () => {
    const limited = await createSession(contextWith(fakeBrowser({ ...ROUTES, GetJourneyListResource: html("", 429) })));
    await expect(limited.journeys(search)).rejects.toMatchObject({ code: "rate_limited", upstreamStatus: 429 });

    const down = await createSession(contextWith(fakeBrowser({ ...ROUTES, SearchJourneysAction: html("", 503) })));
    await expect(down.journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
  });

  it("stops when the home page has no token, without searching", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/": html("<html>_Incapsula_Resource</html>") });
    const session = await createSession(contextWith(browser));
    await expect(session.journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(browser.pages[0]?.paths).toEqual(["/"]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("maps a failing open to upstream_unavailable, and keeps a PontixError as it is", async () => {
    const host = { open: () => Promise.reject(new Error("connect ECONNREFUSED")) } as unknown as AdapterContext["browser"];
    const session = await createSession({ browser: host } as unknown as AdapterContext);
    await expect(session.journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable", adapterId: "alsa" });
  });

  it("maps a rejecting fetch to upstream_unavailable and still closes the page", async () => {
    let closed = false;
    const host = {
      open: async () => ({
        fetch: () => Promise.reject(new Error("Navigation timeout")),
        close: async () => {
          closed = true;
        },
      }),
    } as unknown as AdapterContext["browser"];
    const session = await createSession({ browser: host } as unknown as AdapterContext);
    await expect(session.stations()).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(closed).toBe(true);
  });

  it("does not let a rejecting close mask the original error or fail a successful call", async () => {
    const failing = {
      open: async () => ({ fetch: () => Promise.reject(new Error("boom")), close: () => Promise.reject(new Error("close failed")) }),
    } as unknown as AdapterContext["browser"];
    const bad = await createSession({ browser: failing } as unknown as AdapterContext);
    const error = await bad.stations().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "upstream_unavailable" });
    expect((error as Error).message).not.toContain("close failed");

    const inner = fakeBrowser(ROUTES);
    const wrapped = {
      open: async (url: string) => ({ ...(await inner.host.open(url)), close: () => Promise.reject(new Error("close failed")) }),
    } as unknown as AdapterContext["browser"];
    const good = await createSession({ browser: wrapped } as unknown as AdapterContext);
    await expect(good.stations()).resolves.toHaveLength(3);
  });

  it("shares one in-flight list between concurrent calls, and retries after a failure", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    const [a, b] = await Promise.all([session.stations(), session.stations()]);
    expect(a).toBe(b);
    expect(browser.pages).toHaveLength(1);

    let fail = true;
    const flaky = fakeBrowser({ ...ROUTES, GetOriginsResourceCommand: () => (fail ? html("", 503) : json(ORIGINS_FIXTURE)) });
    const retry = await createSession(contextWith(flaky));
    const results = await Promise.allSettled([retry.stations(), retry.stations()]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(flaky.pages).toHaveLength(1);
    fail = false;
    await expect(retry.stations()).resolves.toHaveLength(3);
    expect(flaky.pages).toHaveLength(2);
  });

  it("does not keep an empty list, so the next call asks again", async () => {
    let empty = true;
    const browser = fakeBrowser({ ...ROUTES, GetOriginsResourceCommand: () => (empty ? json([]) : json(ORIGINS_FIXTURE)) });
    const session = await createSession(contextWith(browser));
    await expect(session.stations()).resolves.toHaveLength(0);
    empty = false;
    await expect(session.stations()).resolves.toHaveLength(3);
    await session.stations();
    expect(browser.pages).toHaveLength(2);
  });

  it("has nothing to check at start and nothing to release", async () => {
    const session = await createSession(contextWith());
    await expect(session.healthcheck()).resolves.toBeUndefined();
    await expect(session.close()).resolves.toBeUndefined();
  });
});
