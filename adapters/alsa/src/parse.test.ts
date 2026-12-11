import { describe, expect, it } from "vitest";
import { DESTINATIONS_FIXTURE, JOURNEYS_FIXTURE, ORIGINS_FIXTURE, PACKAGES_FIXTURE } from "./__fixtures__/alsa.js";
import { extractAuthToken, fold, matchStations, parseJourneys, parsePackages, parseStations, splitDateTime, stripHtml } from "./parse.js";

describe("fold", () => {
  it("drops case, accents and repeated spaces", () => {
    expect(fold("  San  Sebastián ")).toBe("san sebastian");
  });
});

describe("parseStations and matchStations", () => {
  const origins = parseStations(ORIGINS_FIXTURE);

  it("reads a single stop and a group with its stops", () => {
    expect(origins.map((s) => s.id)).toEqual(["425", "90155", "90365"]);
    expect(origins[0]).toMatchObject({ id: "425", name: "Santander", province: "Cantabria, España", stops: [] });
    expect(origins[1]?.stops.map((s) => s.id)).toEqual(["5555", "10007", "6156"]);
  });

  it("matches any case and accents over the name and the stops' names", () => {
    expect(matchStations(origins, "SANTANDER").map((s) => s.id)).toEqual(["425"]);
    expect(matchStations(origins, "barajas").map((s) => s.id)).toEqual(["90155"]);
    expect(matchStations(origins, "madrid canillejas").map((s) => s.id)).toEqual(["90155"]);
    expect(matchStations(origins, "atlantis")).toEqual([]);
  });

  it("reads the destinations list the same way", () => {
    const destinations = parseStations(DESTINATIONS_FIXTURE);
    expect(matchStations(destinations, "torrelavega")[0]).toMatchObject({ id: "431" });
  });

  it("skips an entry without an id or a name, and refuses what is not a list", () => {
    expect(parseStations([{ id: "1" }, { name: "x" }, "x", null])).toEqual([]);
    expect(() => parseStations({ error: true })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("extractAuthToken", () => {
  it("reads the token from the page script", () => {
    expect(extractAuthToken("<script>Liferay.authToken = 'abc123';</script>")).toBe("abc123");
    expect(extractAuthToken("<script>Liferay.authToken='x_y-z'</script>")).toBe("x_y-z");
  });

  it("is undefined when the page carries none", () => {
    expect(extractAuthToken("<html>_Incapsula_Resource</html>")).toBeUndefined();
  });
});

describe("splitDateTime", () => {
  it("turns the site's date into ISO", () => {
    expect(splitDateTime("12/12/2026 06:15")).toEqual({ date: "2026-12-12", time: "06:15" });
    expect(splitDateTime("12-12-2026")).toBeUndefined();
    expect(splitDateTime(undefined)).toBeUndefined();
  });
});

describe("parseJourneys", () => {
  const journeys = parseJourneys(JOURNEYS_FIXTURE);

  it("maps the times, route, line, duration and flags", () => {
    expect(journeys).toHaveLength(3);
    expect(journeys[0]).toMatchObject({
      index: 0,
      departureDate: "2026-12-12",
      departureTime: "00:45",
      arrivalDate: "2026-12-12",
      arrivalTime: "06:15",
      originId: "425",
      originName: "Santander",
      destinationId: "5555",
      line: "Supra",
      serviceTypes: ["Supra"],
      transfers: 0,
      durationMinutes: 330,
      nightBus: true,
      wifi: true,
      bookable: true,
    });
  });

  it("takes the duration from the epoch dates, or decodes `takes` as hours and minutes packed as HMM", () => {
    expect(journeys[0]?.durationMinutes).toBe(330); // epoch dates: 00:45 to 06:15
    expect(journeys.map((j) => j.durationMinutes)).toEqual([330, 340, 300]); // the others have only `takes`: 540, 500
    const base = { index: 0, originId: "1", destinationId: "2", departureDataToFilter: "12/12/2026 16:00", arrivalDataToFilter: "12/12/2026 22:45" };
    expect(parseJourneys({ journeys: [{ ...base, takes: 645 }] })[0]?.durationMinutes).toBe(405);
    expect(parseJourneys({ journeys: [{ ...base, takes: 645, departureDate: 0, arrivalDate: 24_300_000 }] })[0]?.durationMinutes).toBe(405);
    expect(parseJourneys({ journeys: [{ ...base }] })[0]?.durationMinutes).toBeNull();
  });

  it("reads the fares and the cheapest price, and a journey with no line has none", () => {
    expect(journeys[0]?.fares[0]).toEqual({ name: "SUPER FLEX", description: "Puedes anular y cambiar", priceEur: 47.94 });
    expect(journeys[0]?.cheapestEur).toBe(47.94);
    expect(journeys[1]).toMatchObject({ index: 2, line: null, nightBus: false, wifi: false });
  });

  it("refuses an answer with no journey list, and skips a journey it cannot read", () => {
    expect(() => parseJourneys({ nope: 1 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(parseJourneys({ journeys: [{ index: 0 }] })).toEqual([]);
  });
});

describe("parsePackages", () => {
  const packages = parsePackages(PACKAGES_FIXTURE);

  it("maps prices and flags, with the HTML of the observations as plain text", () => {
    expect(packages.map((p) => p.id)).toEqual(["641", "626", "46"]);
    expect(packages[0]).toMatchObject({ name: "Superflexible", priceEur: 4, genericPriceEur: 5, recommended: true, enabled: true });
    expect(packages[0]?.includes).toContain("Cambios gratis hasta 24h antes de la salida");
    expect(packages[0]?.conditions.join(" ")).toContain("Cambios: Gratis hasta 24h antes de la salida.");
    expect(JSON.stringify(packages)).not.toMatch(/<|&lt;/);
    expect(packages[2]).toMatchObject({ enabled: false });
  });

  it("refuses an answer with no package list", () => {
    expect(() => parsePackages([])).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("stripHtml", () => {
  it("drops tags, decodes entities and collapses space", () => {
    expect(stripHtml('<p style="x">a&nbsp;&amp; b<br>c</p>')).toBe("a & b c");
  });

  it("decodes named entities generally and leaves unknown ones alone", () => {
    expect(stripHtml("Selecci&oacute;n &Ntilde;u&ntilde;o &iexcl;Hola&excl;? &iquest;s&iacute;? 5&euro; 1&ordm; &laquo;x&raquo; a&hellip;b &ndash; &mdash; &middot;")).toBe(
      "Selecci\u00F3n \u00D1u\u00F1o \u00A1Hola&excl;? \u00BFs\u00ED? 5\u20AC 1\u00BA \u00ABx\u00BB a\u2026b \u2013 \u2014 \u00B7",
    );
    expect(stripHtml("&madeup; &amp;lt;")).toBe("&madeup; &lt;");
  });

  it("decodes decimal and hexadecimal numeric entities", () => {
    expect(stripHtml("&#8364; &#x20AC; &#X20ac; &#65;")).toBe("\u20AC \u20AC \u20AC A");
    expect(stripHtml("&#0; &#xD800; &#99999999;")).toBe("&#0; &#xD800; &#99999999;");
  });

  it("turns the euro entity of the fixture observations into the symbol", () => {
    const text = JSON.stringify(parsePackages(PACKAGES_FIXTURE));
    expect(text).toContain("2,5\u20AC");
    expect(text).not.toContain("&euro;");
  });
});
