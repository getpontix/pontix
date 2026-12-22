import { describe, expect, it } from "vitest";
import { API_BASE, MAX_PAGE, PAGE_SIZE } from "./ids.js";
import { EXPERIENCE_CODES, offerId, offerUrl, parseCountry, parseLang, parsePage, parseRegion, POSTED_WITHIN_CODES, SCHEDULE_CODES, searchRequest, webUrl } from "./urls.js";

const ID = "MTAwMDEtMTAwNDExNDIzMS1TIDE";

describe("searchRequest", () => {
  it("posts to the search endpoint with the portal's own body, Spain by default", () => {
    const { url, body } = searchRequest({ keyword: " developer ", sessionId: "s1" });
    expect(url).toBe(`${API_BASE}/jv-search/search`);
    expect(body).toMatchObject({
      resultsPerPage: PAGE_SIZE,
      page: 1,
      sortSearch: "MOST_RECENT",
      keywords: [{ keyword: "developer", specificSearchCode: "EVERYWHERE" }],
      publicationPeriod: null,
      locationCodes: ["es"],
      positionScheduleCodes: [],
      requiredExperienceCodes: [],
      sessionId: "s1",
    });
  });

  it("sends no keyword when there is none, and a fresh session id when none is given", () => {
    const a = searchRequest({ keyword: "   " }).body;
    const b = searchRequest({}).body;
    expect(a.keywords).toEqual([]);
    expect(typeof a.sessionId).toBe("string");
    expect(a.sessionId).not.toBe(b.sessionId);
  });

  it("maps every filter to the code the portal answers to", () => {
    const { body } = searchRequest({ country: "FR", schedule: "parttime", experience: "between_2_and_5_years", postedWithin: "week", page: 3, sessionId: "s" });
    expect(body).toMatchObject({ locationCodes: ["fr"], positionScheduleCodes: ["parttime"], requiredExperienceCodes: ["between_2_and_5_years"], publicationPeriod: "LAST_WEEK", page: 3 });
  });

  it("uses the region alone as the location when one is given", () => {
    expect(searchRequest({ region: "ES30", sessionId: "s" }).body.locationCodes).toEqual(["es30"]);
    expect(searchRequest({ country: "de", region: "dea", sessionId: "s" }).body.locationCodes).toEqual(["dea"]);
  });

  it("exposes the code tables it checked live", () => {
    expect(POSTED_WITHIN_CODES).toEqual({ day: "LAST_DAY", "3days": "LAST_THREE_DAYS", week: "LAST_WEEK", month: "LAST_MONTH" });
    expect(Object.keys(SCHEDULE_CODES)).toEqual(["fulltime", "parttime", "flextime"]);
    expect(Object.keys(EXPERIENCE_CODES)).toHaveLength(5);
  });

  it("refuses a region outside the country, an unknown filter value and a bad page, before any request", () => {
    expect(() => searchRequest({ country: "es", region: "fr10" })).toThrowError(/start with/);
    expect(() => searchRequest({ schedule: "nights" as never })).toThrowError(/schedule/);
    expect(() => searchRequest({ experience: "lots" as never })).toThrowError(/experience/);
    expect(() => searchRequest({ postedWithin: "year" as never })).toThrowError(/postedWithin/);
    expect(() => searchRequest({ page: 0 })).toThrowError(/page/);
  });
});

describe("validators", () => {
  it("parseCountry lowercases a two-letter code and refuses anything else", () => {
    expect(parseCountry("ES")).toBe("es");
    for (const bad of ["", "spain", "e", "e1", "es "]) expect(() => parseCountry(bad), bad).toThrowError(/country/);
  });

  it("parseRegion lowercases a NUTS code that starts with the country", () => {
    expect(parseRegion("ES61", "es")).toBe("es61");
    expect(parseRegion("es300", "es")).toBe("es300");
    expect(() => parseRegion("es", "es")).toThrowError(/region/);
    expect(() => parseRegion("es-61", "es")).toThrowError(/region/);
    expect(() => parseRegion("de21", "es")).toThrowError(/start with/);
  });

  it("parsePage accepts whole numbers from 1 to the limit", () => {
    expect(parsePage(undefined)).toBe(1);
    expect(parsePage(MAX_PAGE)).toBe(MAX_PAGE);
    for (const bad of [0, -1, 1.5, MAX_PAGE + 1, Number.NaN]) expect(() => parsePage(bad), String(bad)).toThrowError(/page/);
  });

  it("parseLang lowercases a two-letter language and defaults to English", () => {
    expect(parseLang(undefined)).toBe("en");
    expect(parseLang("ES")).toBe("es");
    expect(() => parseLang("english")).toThrowError(/lang/);
  });

  it("offerId accepts the portal's opaque ids and refuses anything that could change the path", () => {
    expect(offerId(` ${ID} `)).toBe(ID);
    for (const bad of ["", "abc", "../etc/passwd", `${ID}/x`, `${ID}?lang=en`, "a b c d e f g", "x".repeat(300)]) expect(() => offerId(bad), bad).toThrowError(/vacancy id/);
  });
});

describe("offerUrl and webUrl", () => {
  it("builds the API detail URL for a language", () => {
    expect(offerUrl(ID, "fr")).toBe(`${API_BASE}/jv/id/${ID}?lang=fr`);
  });

  it("builds the portal page a person opens, and defaults to English", () => {
    expect(webUrl(ID, "es")).toBe(`https://europa.eu/eures/portal/jv-se/jv-details/${ID}?lang=es`);
    expect(webUrl(ID)).toBe(`https://europa.eu/eures/portal/jv-se/jv-details/${ID}?lang=en`);
  });
});
