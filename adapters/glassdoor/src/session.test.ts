import { type AdapterContext, PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { BLANK_PAGE, JUST_A_MOMENT_PAGE, LISTING_A, LISTING_B, LOCATIONS_JSON, offerPage, SECURITY_PAGE, searchPage } from "./__fixtures__/glassdoor.js";
import { createSession } from "./session.js";

const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;
const query = { keyword: "cocinero", location: "Valdivia" } as const;
const locations = { "/autocomplete/location": { status: 200, contentType: "application/json", text: LOCATIONS_JSON } };

const failure = async (run: () => Promise<unknown>): Promise<{ code?: string; message: string; upstreamStatus?: number }> => {
  try {
    await run();
  } catch (error) {
    return error as { code?: string; message: string; upstreamStatus?: number };
  }
  return { message: "did not throw" };
};

describe("the session", () => {
  it("opens the home page once, looks the city up, then reads one search, all same-origin GETs in one page that is closed", async () => {
    const browser = fakeBrowser({ ...locations, "SRCH_": html(searchPage()) });
    const result = await (await createSession(contextWith(browser))).search({ ...query, postedWithin: "week" });

    expect(result.count).toBe(13);
    expect(result.shown).toBe(3);
    expect(result.city).toEqual({ name: "Valdivia", region: "Ciudad Imaginaria" });
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]?.url).toBe("https://www.glassdoor.es/");
    expect(browser.pages[0]?.requests).toEqual([
      { target: "/autocomplete/location?locationTypeFilters=CITY&caller=jobs&term=Valdivia", init: { method: "GET", headers: { accept: "application/json" } } },
      { target: "/Empleo/valdivia-cocinero-empleos-SRCH_IL.0,8_IC1001_KO9,17.htm?fromAge=7", init: { method: "GET", headers: { accept: "text/html" } } },
    ]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("searches by keyword alone with no city lookup, and says no city was searched", async () => {
    const browser = fakeBrowser({ "SRCH_": html(searchPage()) });
    const result = await (await createSession(contextWith(browser))).search({ keyword: "cocinero" });
    expect(browser.pages[0]?.requests.map((request) => request.target)).toEqual(["/Empleo/cocinero-empleos-SRCH_KO0,8.htm"]);
    expect(result.city).toBeUndefined();
  });

  it("searches by city alone", async () => {
    const browser = fakeBrowser({ ...locations, "SRCH_": html(searchPage()) });
    await (await createSession(contextWith(browser))).search({ location: "Valdivia" });
    expect(browser.pages[0]?.requests.map((request) => request.target)[1]).toBe("/Empleo/valdivia-empleos-SRCH_IL.0,8_IC1001.htm");
  });

  it("takes the first Spanish city, skipping a city of another country and a region", async () => {
    const mixed = JSON.stringify([
      { id: 9, locationType: "C", label: "Valdivia", country2LetterIso: "CL" },
      { id: 2001, locationType: "S", label: "Región", country2LetterIso: "ES" },
      { id: 1002, locationType: "C", label: "Valdivia de Arriba", stateName: "Región Falsa", country2LetterIso: "ES" },
    ]);
    const browser = fakeBrowser({ "/autocomplete/location": json(JSON.parse(mixed)), "SRCH_": html(searchPage()) });
    const result = await (await createSession(contextWith(browser))).search({ location: "Valdivia" });
    expect(result.city).toEqual({ name: "Valdivia de Arriba", region: "Región Falsa" });
    expect(browser.pages[0]?.requests[1]?.target).toContain("_IC1002");
  });

  it("says Glassdoor knows no Spanish city by that name, and that regions are not supported, when the lookup finds none; no search is made", async () => {
    for (const reply of [json([]), json([{ id: 9, locationType: "C", label: "Valdivia", country2LetterIso: "CL" }]), json([{ id: 2001, locationType: "S", label: "Andalucía" }])]) {
      const browser = fakeBrowser({ "/autocomplete/location": reply, "SRCH_": html(searchPage()) });
      const error = await failure(async () => (await createSession(contextWith(browser))).search({ location: "Andalucía" }));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("Spanish city");
      expect(error.message).toContain("regions are not supported");
      expect(browser.pages[0]?.requests).toHaveLength(1);
      expect(browser.pages[0]?.closed).toBe(true);
    }
  });

  it("refuses a region the lookup answers with one of its cities, instead of silently searching that city", async () => {
    const regionCity = json([{ id: 3001, locationType: "C", label: "Ciudad Ficticia", cityName: "Ciudad Ficticia", stateName: "Andalucía", country2LetterIso: "ES" }]);
    const browser = fakeBrowser({ "/autocomplete/location": regionCity, "SRCH_": html(searchPage()) });
    const error = await failure(async () => (await createSession(contextWith(browser))).search({ keyword: "cocinero", location: "Andalucía" }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("regions are not supported");
    expect(browser.pages[0]?.requests).toHaveLength(1);
  });

  it("matches the city name without regard to case or accents, and accepts a longer label that starts with it", async () => {
    const browser = fakeBrowser({
      "/autocomplete/location": json([{ id: 4001, locationType: "C", label: "Cádiz Imaginario, Región Falsa", stateName: "Región Falsa", country2LetterIso: "ES" }]),
      "SRCH_": html(searchPage()),
    });
    const result = await (await createSession(contextWith(browser))).search({ location: "cadiz" });
    expect(result.city?.name).toBe("Cádiz Imaginario, Región Falsa");
  });

  it("is upstream_changed when the city lookup does not answer JSON, or answers JSON that is not a list", async () => {
    for (const reply of [html("<html>hola</html>"), json({ not: "a list" }), { status: 200, contentType: "application/json", text: "nope" }]) {
      const browser = fakeBrowser({ "/autocomplete/location": reply });
      expect((await failure(async () => (await createSession(contextWith(browser))).search(query))).code).toBe("upstream_changed");
    }
  });

  it("reads one offer with one GET of the search path that opens it, from an id or a link", async () => {
    const browser = fakeBrowser({ "jl=": html(offerPage(LISTING_A)) });
    const session = await createSession(contextWith(browser));
    const offer = await session.offer(LISTING_A);

    expect(offer.id).toBe(LISTING_A);
    expect(browser.pages[0]?.requests).toEqual([{ target: `/Empleo/empleo-empleos-SRCH_KO0,6.htm?jl=${LISTING_A}`, init: { method: "GET", headers: { accept: "text/html" } } }]);
    expect(browser.pages[0]?.closed).toBe(true);

    await session.offer(`https://www.glassdoor.es/job-listing/x-JV.htm?jl=${LISTING_A}`);
    expect(browser.pages[1]?.requests.map((request) => request.target)).toEqual([`/Empleo/empleo-empleos-SRCH_KO0,6.htm?jl=${LISTING_A}`]);
  });

  it("refuses a malformed search or id before opening any page", async () => {
    const browser = fakeBrowser({});
    const session = await createSession(contextWith(browser));
    expect((await failure(() => session.search({}))).code).toBe("invalid_input");
    expect((await failure(() => session.search({ keyword: "+++" }))).code).toBe("invalid_input");
    expect((await failure(() => session.offer("nope"))).code).toBe("invalid_input");
    expect(browser.pages).toEqual([]);
  });

  it("says not_supported without a browser", async () => {
    expect((await failure(async () => (await createSession(contextWith())).search(query))).code).toBe("not_supported");
  });

  it("is invalid_input when the page opened another listing than the one asked for, or none", async () => {
    const other = fakeBrowser({ "jl=": html(offerPage(LISTING_A)) });
    const error = await failure(async () => (await createSession(contextWith(other))).offer(LISTING_B));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("no longer online");
    const none = fakeBrowser({ "jl=": html(searchPage({ selected: null })) });
    expect((await failure(async () => (await createSession(contextWith(none))).offer(LISTING_A))).code).toBe("invalid_input");
  });
});

describe("the human check", () => {
  it("is asked for when the visitor check answers, whatever the status, for a search, a city lookup and an offer", async () => {
    for (const status of [200, 403, 503]) {
      for (const page of [SECURITY_PAGE, JUST_A_MOMENT_PAGE]) {
        const browser = fakeBrowser({ "/autocomplete": html(page, status), "SRCH_": html(page, status) });
        const session = await createSession(contextWith(browser));
        const searched = await failure(() => session.search(query));
        expect(searched.code, String(status)).toBe("human_check_required");
        expect(searched.message).toContain("Confirm you're human");
        expect((await failure(() => session.search({ keyword: "cocinero" }))).code, String(status)).toBe("human_check_required");
        expect((await failure(() => session.offer(LISTING_A))).code, String(status)).toBe("human_check_required");
        expect(browser.pages.every((opened) => opened.closed)).toBe(true);
      }
    }
  });

  it("is asked for when the browser landed off the site's own host on the home page, with no request made", async () => {
    const browser = fakeBrowser({}, "https://example.com/");
    expect((await failure(async () => (await createSession(contextWith(browser))).search(query))).code).toBe("human_check_required");
    expect(browser.pages[0]?.requests).toEqual([]);
    expect(browser.pages[0]?.closed).toBe(true);
  });
});

describe("refusals and failures", () => {
  it("treats a 401 or 403 that is not the visitor check as upstream_unavailable, with the status and no invented sign-in message", async () => {
    for (const status of [401, 403]) {
      const browser = fakeBrowser({ "jl=": html("<html>Forbidden</html>", status) });
      const error = await failure(async () => (await createSession(contextWith(browser))).offer(LISTING_A));
      expect(error, String(status)).toMatchObject({ code: "upstream_unavailable", upstreamStatus: status });
      expect(error.message).not.toContain("sign in");
    }
  });

  it("reports a fetch that throws with its own reason, not as a sign-in request, and closes the page", async () => {
    for (const reason of ["Failed to fetch", "Target closed"]) {
      const browser = fakeBrowser({});
      const original = browser.host.open.bind(browser.host);
      browser.host.open = async (url) => {
        const page = await original(url);
        return { ...page, url: page.url, fetch: async () => Promise.reject(new Error(reason)), close: page.close };
      };
      const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
      expect(error.code).toBe("upstream_unavailable");
      expect(error.message).toContain(reason);
      expect(error.message).not.toContain("sign in");
      expect(browser.pages[0]?.closed).toBe(true);
    }
  });

  it("passes on an error the browser host already classified", async () => {
    const browser = fakeBrowser({});
    const original = browser.host.open.bind(browser.host);
    browser.host.open = async (url) => {
      const page = await original(url);
      const moved = new PontixError("upstream_unavailable", "The page moved to https://elsewhere.example, which is not a declared origin.");
      return { ...page, url: page.url, fetch: async () => Promise.reject(moved), close: page.close };
    };
    expect((await failure(async () => (await createSession(contextWith(browser))).search(query))).message).toBe("The page moved to https://elsewhere.example, which is not a declared origin.");
  });

  it("maps 429 to rate_limited and 5xx to upstream_unavailable, with the status", async () => {
    const limited = fakeBrowser({ "jl=": html("", 429) });
    expect(await failure(async () => (await createSession(contextWith(limited))).offer(LISTING_A))).toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    for (const status of [500, 502, 503]) {
      const down = fakeBrowser({ "jl=": html("<html>down</html>", status) });
      expect(await failure(async () => (await createSession(contextWith(down))).offer(LISTING_A)), String(status)).toMatchObject({ code: "upstream_unavailable", upstreamStatus: status });
    }
  });

  it("maps a missing page to invalid_input, and any other status to upstream_unavailable", async () => {
    for (const status of [404, 410]) {
      const gone = fakeBrowser({ "jl=": html(BLANK_PAGE, status) });
      expect((await failure(async () => (await createSession(contextWith(gone))).offer(LISTING_A))).code, String(status)).toBe("invalid_input");
    }
    const odd = fakeBrowser({ "jl=": html(BLANK_PAGE, 418) });
    expect(await failure(async () => (await createSession(contextWith(odd))).offer(LISTING_A))).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 418 });
  });

  it("maps a missing search page or city lookup to upstream_changed: the route moved, the caller's input is not wrong", async () => {
    for (const status of [404, 410]) {
      const search = fakeBrowser({ "SRCH_": html(BLANK_PAGE, status) });
      const searchError = await failure(async () => (await createSession(contextWith(search))).search({ keyword: "cocinero" }));
      expect(searchError, `search ${status}`).toMatchObject({ code: "upstream_changed", upstreamStatus: status });
      expect(searchError.message).not.toContain("no longer online");
      const lookup = fakeBrowser({ "/autocomplete/location": { status, contentType: "application/json", text: "{}" }, "SRCH_": html(searchPage()) });
      expect(await failure(async () => (await createSession(contextWith(lookup))).search(query)), `lookup ${status}`).toMatchObject({ code: "upstream_changed", upstreamStatus: status });
    }
  });

  it("maps a page of another shape to upstream_changed and a non-HTML answer to upstream_unavailable", async () => {
    const other = fakeBrowser({ "SRCH_": html(BLANK_PAGE) });
    expect((await failure(async () => (await createSession(contextWith(other))).search({ keyword: "x" }))).code).toBe("upstream_changed");
    const data = fakeBrowser({ "SRCH_": json({ not: "html" }) });
    expect((await failure(async () => (await createSession(contextWith(data))).search({ keyword: "x" }))).code).toBe("upstream_unavailable");
  });

  it("wraps a browser that cannot open the page as upstream_unavailable", async () => {
    const browser = fakeBrowser({});
    browser.host.open = async () => Promise.reject(new Error("browser gone"));
    const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message).toContain("browser gone");
  });

  it("has nothing to prove at healthcheck and nothing to close", async () => {
    const session = await createSession(contextWith());
    await expect(session.healthcheck?.()).resolves.toBeUndefined();
    await expect(session.close?.()).resolves.toBeUndefined();
  });
});
