import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { API_KEY, CONFIG_FIXTURE, SALES_CHANNEL_FIXTURE, SEARCH_FIXTURE, STATIONS_FIXTURE } from "./__fixtures__/iryo.js";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { CONFIG_PATH, SALES_CHANNEL_URL, SEARCH_URL, STATIONS_URL, createSession, searchBody } from "./session.js";

const search = { originId: "X0000", destinationId: "71801", date: "2026-12-29", adults: 2 };
const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;

const ROUTES = {
  [CONFIG_PATH]: json(CONFIG_FIXTURE),
  "/b2c/support/stations": json(STATIONS_FIXTURE),
  "/b2c/config/sales-channel": json(SALES_CHANNEL_FIXTURE),
  "/b2c/availability/search": json(SEARCH_FIXTURE),
};

/** Everything a failing session may have said, to prove the key is never in it. */
const said = (error: unknown): string => JSON.stringify({ message: (error as Error).message, ...(error as object) });

describe("the requests", () => {
  it("builds the search body with one adult passenger each, the cfg token and the station codes", () => {
    expect(searchBody(search, "cfg")).toEqual({
      cfgToken: "cfg",
      currency: "EUR",
      passengers: [
        { id: "passenger_1", type: "AD" },
        { id: "passenger_2", type: "AD" },
      ],
      travels: [{ origin: "X0000", destination: "71801", direction: "outbound", departure: "2026-12-29" }],
    });
  });

  it("asks the support and config calls with the site's own query", () => {
    expect(STATIONS_URL).toBe("https://api.iryo.eu/b2c/support/stations?lang=es&kcClient=b2c&requestChannel=WEB");
    expect(SALES_CHANNEL_URL).toBe("https://api.iryo.eu/b2c/config/sales-channel?lang=es&kcClient=b2c&requestChannel=WEB&uuid=");
    expect(SEARCH_URL).toBe("https://api.iryo.eu/b2c/availability/search");
  });
});

describe("the session", () => {
  it("lists stations in one page that it closes, and keeps the list for the next call", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));

    expect((await session.stations()).map((station) => station.id)).toContain("71801");
    await session.stations();

    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]).toMatchObject({ url: "https://iryo.eu/es/home", closed: true });
    expect(browser.pages[0]?.requests.map((request) => request.target)).toEqual([CONFIG_PATH, STATIONS_URL]);
  });

  it("sends the API key on the API calls only, and nothing to the config", async () => {
    const browser = fakeBrowser(ROUTES);
    await (await createSession(contextWith(browser))).stations();
    const [config, stations] = browser.pages[0]?.requests ?? [];

    expect(config?.init?.headers ?? {}).not.toHaveProperty("Ocp-Apim-Subscription-Key");
    expect(stations?.init).toMatchObject({ method: "GET", headers: { "Ocp-Apim-Subscription-Key": API_KEY } });
  });

  it("searches in one page: config, stations, sales channel, then the search as JSON", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));

    const { journeys } = await session.journeys(search);

    expect(journeys).toHaveLength(3);
    expect(journeys[0]?.originName).toBe("Madrid-Atocha");
    expect(browser.pages).toHaveLength(1);
    const requests = browser.pages[0]?.requests ?? [];
    expect(requests.map((request) => request.target)).toEqual([CONFIG_PATH, STATIONS_URL, SALES_CHANNEL_URL, SEARCH_URL]);
    const post = requests[3]?.init;
    expect(post).toMatchObject({ method: "POST", headers: { "Ocp-Apim-Subscription-Key": API_KEY, "content-type": "application/json" } });
    expect(JSON.parse(post?.body ?? "")).toEqual(searchBody(search, "test-cfg-token"));
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("does not list the stations again for a search once it has them", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await session.stations();
    await session.journeys(search);

    expect(browser.pages[1]?.requests.map((request) => request.target)).toEqual([CONFIG_PATH, SALES_CHANNEL_URL, SEARCH_URL]);
  });

  it("finds the key however deep the config nests it", async () => {
    const browser = fakeBrowser({ ...ROUTES, [CONFIG_PATH]: json({ a: [{ b: { apiManager: "deep-key" } }] }) });
    await (await createSession(contextWith(browser))).stations();
    expect(browser.pages[0]?.requests[1]?.init?.headers).toMatchObject({ "Ocp-Apim-Subscription-Key": "deep-key" });
  });
});

describe("the human check", () => {
  it("stops with human_check_required, without a request, when the browser landed on the challenge, and closes the page", async () => {
    const browser = fakeBrowser(ROUTES, "https://iryo.eu/es/challenge?from=home");
    const error = await (await createSession(contextWith(browser))).journeys(search).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "human_check_required", adapterId: "iryo" });
    expect((error as Error).message).toContain("Pontix panel");
    expect(browser.pages[0]?.requests).toEqual([]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("stops with human_check_required when the config answers HTML", async () => {
    const browser = fakeBrowser({ ...ROUTES, [CONFIG_PATH]: html("<html>Just a moment...</html>", 403) });
    await expect((await createSession(contextWith(browser))).stations()).rejects.toMatchObject({ code: "human_check_required" });
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("stops with human_check_required when an API answer is not JSON, on any status", async () => {
    for (const status of [200, 403]) {
      const browser = fakeBrowser({ ...ROUTES, "/b2c/availability/search": html("<!DOCTYPE html><title>Just a moment</title>", status) });
      await expect((await createSession(contextWith(browser))).journeys(search)).rejects.toMatchObject({ code: "human_check_required" });
      expect(browser.pages[0]?.closed).toBe(true);
    }
  });

  it("does not take a plain-text non-JSON answer for the check", async () => {
    const browser = fakeBrowser({ ...ROUTES, "/b2c/support/stations": { status: 502, contentType: "text/plain", text: "Bad gateway" } });
    await expect((await createSession(contextWith(browser))).stations()).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });
  });
});

describe("errors", () => {
  it("says a browser is needed when there is none", async () => {
    const session = await createSession(contextWith());
    const error = await session.journeys(search).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "not_supported", adapterId: "iryo" });
    expect((error as Error).message).toContain("PONTIX_LOGIN_CDP_URL");
  });

  it("maps 429 to rate_limited and a refused key to upstream_changed, without ever saying the key", async () => {
    const limited = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/availability/search": json({ error: "slow down" }, 429) })));
    const limitedError = await limited.journeys(search).catch((e: unknown) => e);
    expect(limitedError).toMatchObject({ code: "rate_limited", upstreamStatus: 429 });

    const refused = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/support/stations": json({ message: `Access denied ${API_KEY}` }, 401) })));
    const refusedError = await refused.stations().catch((e: unknown) => e);
    expect(refusedError).toMatchObject({ code: "upstream_changed", upstreamStatus: 401 });

    for (const error of [limitedError, refusedError]) expect(said(error)).not.toContain(API_KEY);
  });

  it("maps another non-2xx JSON answer to upstream_unavailable", async () => {
    const session = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/config/sales-channel": json({ error: "down" }, 503) })));
    await expect(session.journeys(search)).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
  });

  it("is upstream_changed when the config has no key or the sales channel no token", async () => {
    const noKey = await createSession(contextWith(fakeBrowser({ ...ROUTES, [CONFIG_PATH]: json({ env: "pro" }) })));
    await expect(noKey.stations()).rejects.toMatchObject({ code: "upstream_changed" });

    const noToken = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/config/sales-channel": json({ currency: "EUR" }) })));
    await expect(noToken.journeys(search)).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("reports an HTML outage page as unavailable, and an HTML 403 as the human check", async () => {
    const outage = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/support/stations": html("<html>502</html>", 502) })));
    await expect(outage.stations()).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });
    const check = await createSession(contextWith(fakeBrowser({ ...ROUTES, "/b2c/support/stations": html("<html>Just a moment</html>", 403) })));
    await expect(check.stations()).rejects.toMatchObject({ code: "human_check_required" });
  });

  it("never carries the key in any error, whatever fails", async () => {
    const failures = [
      { ...ROUTES, "/b2c/support/stations": html("", 503) },
      { ...ROUTES, "/b2c/support/stations": json({ rows: [] }) },
      { ...ROUTES, "/b2c/availability/search": json({ data: { offer: "x" } }) },
      { ...ROUTES, "/b2c/availability/search": html("<html></html>") },
    ];
    for (const routes of failures) {
      const error = await (await createSession(contextWith(fakeBrowser(routes)))).journeys(search).catch((e: unknown) => e);
      expect(error, JSON.stringify(routes)).toBeInstanceOf(Error);
      expect(said(error)).not.toContain(API_KEY);
    }
  });

  it("maps a failing open and a rejecting fetch to upstream_unavailable, closing the page", async () => {
    const down = { open: () => Promise.reject(new Error("connect ECONNREFUSED")) } as unknown as AdapterContext["browser"];
    await expect((await createSession({ browser: down } as unknown as AdapterContext)).journeys(search)).rejects.toMatchObject({
      code: "upstream_unavailable",
      adapterId: "iryo",
    });

    let closed = false;
    const host = {
      open: async () => ({
        url: "https://iryo.eu/es/home",
        fetch: () => Promise.reject(new Error("Navigation timeout")),
        close: async () => {
          closed = true;
        },
      }),
    } as unknown as AdapterContext["browser"];
    await expect((await createSession({ browser: host } as unknown as AdapterContext)).stations()).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(closed).toBe(true);
  });

  it("does not let a rejecting close mask the original error or fail a successful call", async () => {
    const inner = fakeBrowser(ROUTES);
    const wrapped = {
      open: async (url: string) => ({ ...(await inner.host.open(url)), close: () => Promise.reject(new Error("close failed")) }),
    } as unknown as AdapterContext["browser"];
    await expect((await createSession({ browser: wrapped } as unknown as AdapterContext)).stations()).resolves.toHaveLength(16);
  });
});

describe("the station list", () => {
  it("shares one in-flight load between concurrent calls, and retries after a failure", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    const [a, b] = await Promise.all([session.stations(), session.stations()]);
    expect(a).toBe(b);
    expect(browser.pages).toHaveLength(1);

    let fail = true;
    const flaky = fakeBrowser({ ...ROUTES, "/b2c/support/stations": () => (fail ? json({}, 503) : json(STATIONS_FIXTURE)) });
    const retry = await createSession(contextWith(flaky));
    const results = await Promise.allSettled([retry.stations(), retry.stations()]);
    expect(results.every((result) => result.status === "rejected")).toBe(true);
    expect(flaky.pages).toHaveLength(1);
    fail = false;
    await expect(retry.stations()).resolves.toHaveLength(16);
  });

  it("does not keep an empty list, so the next call asks again", async () => {
    let empty = true;
    const browser = fakeBrowser({ ...ROUTES, "/b2c/support/stations": () => (empty ? json({ data: [] }) : json(STATIONS_FIXTURE)) });
    const session = await createSession(contextWith(browser));
    await expect(session.stations()).resolves.toHaveLength(0);
    empty = false;
    await expect(session.stations()).resolves.toHaveLength(16);
    expect(browser.pages).toHaveLength(2);
  });

  it("has nothing to check at start, opens no page for it, and nothing to release", async () => {
    const browser = fakeBrowser(ROUTES);
    const session = await createSession(contextWith(browser));
    await expect(session.healthcheck()).resolves.toBeUndefined();
    await expect(session.close()).resolves.toBeUndefined();
    expect(browser.pages).toHaveLength(0);
  });
});
