import { describe, expect, it } from "vitest";
import { SEARCH_FIXTURE, STATIONS_FIXTURE } from "./__fixtures__/iryo.js";
import { findString, fold, matchStations, parseDuration, parseJourneys, parseStations } from "./parse.js";

const stations = parseStations(STATIONS_FIXTURE);

describe("findString", () => {
  it("finds a key at any depth, in objects and arrays, and skips an empty string", () => {
    expect(findString({ a: { b: [{ c: { apiManager: "k" } }] } }, "apiManager")).toBe("k");
    expect(findString({ apiManager: "", x: { apiManager: "second" } }, "apiManager")).toBe("second");
    expect(findString({ apiManager: 5 }, "apiManager")).toBeUndefined();
    expect(findString(null, "apiManager")).toBeUndefined();
  });
});

describe("stations", () => {
  it("reads the code, name, city and the stations a group covers", () => {
    expect(stations).toHaveLength(16);
    expect(stations.find((station) => station.id === "71801")).toMatchObject({ name: "Barcelona-Sants", city: "Barcelona", children: [] });
    expect(stations.find((station) => station.id === "X0000")).toMatchObject({ name: "Madrid-Todas las estaciones", children: ["60000", "17000"] });
  });

  it("matches every word of a query against name, city and short code, ignoring case and accents", () => {
    expect(fold("  Córdoba  ")).toBe("cordoba");
    expect(matchStations(stations, "cordoba").map((station) => station.city)).toEqual(expect.arrayContaining(["Córdoba"]));
    expect(matchStations(stations, "madrid todas").map((station) => station.id)).toEqual(["X0000"]);
    expect(matchStations(stations, "zzz")).toEqual([]);
  });

  it("is upstream_changed when the list is not there", () => {
    expect(() => parseStations({ rows: [] })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseStations(null)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("durations", () => {
  it("turns ISO 8601 into minutes, and anything else into null", () => {
    expect(parseDuration("PT3H16M")).toBe(196);
    expect(parseDuration("PT45M")).toBe(45);
    expect(parseDuration("PT2H")).toBe(120);
    expect(parseDuration("P1DT1H")).toBe(1500);
    expect(parseDuration("PT")).toBeNull();
    expect(parseDuration("3h")).toBeNull();
    expect(parseDuration(undefined)).toBeNull();
  });
});

describe("journeys", () => {
  const { journeys, fareTypes } = parseJourneys(SEARCH_FIXTURE, stations);

  it("reads local times, stations, trains, duration and transfers", () => {
    expect(journeys).toHaveLength(3);
    expect(journeys[0]).toMatchObject({
      index: 1,
      departureDate: "2026-12-29",
      departureTime: "06:09",
      arrivalDate: "2026-12-29",
      arrivalTime: "09:25",
      originId: "60000",
      destinationId: "71801",
      destinationName: "Barcelona-Sants",
      trains: ["06061"],
      transfers: 0,
      durationMinutes: 196,
      bookable: true,
    });
    expect(journeys.map((journey) => journey.index)).toEqual([1, 2, 3]);
  });

  it("names a station the list does not know by its code", () => {
    const parsed = parseJourneys(SEARCH_FIXTURE, []);
    expect(parsed.journeys[0]).toMatchObject({ originName: "60000", destinationName: "71801" });
  });

  it("lists every fare by name and price, cheapest first, with the cheapest price", () => {
    expect(journeys[0]?.fares).toEqual([
      expect.objectContaining({ family: "IN02", name: "Inicial", priceEur: 39.01 }),
      expect.objectContaining({ family: "IQ01", name: "Quiet Coach", priceEur: 39.01 }),
      expect.objectContaining({ family: "IN01", name: "Inicial Superior", priceEur: 47.01 }),
      expect.objectContaining({ family: "IF02", name: "Infinita", priceEur: 58.12 }),
      expect.objectContaining({ family: "IF01", name: "Infinita Bistró", priceEur: 77.53 }),
    ]);
    expect(journeys[0]?.cheapestEur).toBe(39.01);
    expect(journeys[1]?.fares.map((fare) => fare.family)).toEqual(expect.arrayContaining(["IN01", "IN02"]));
  });

  it("explains each fare once, with its description", () => {
    expect(fareTypes.map((type) => type.name)).toEqual(expect.arrayContaining(["Inicial", "Inicial Superior", "Infinita", "Infinita Bistró"]));
    expect(new Set(fareTypes.map((type) => type.name)).size).toBe(fareTypes.length);
    expect(fareTypes.find((type) => type.name === "Inicial")?.description).toContain("most economical");
  });

  it("falls back to the product names of the offer, then to the family, for a fare without a text", () => {
    const offer = (SEARCH_FIXTURE as { data: { offer: Record<string, unknown> } }).data.offer;
    const stripped = structuredClone(offer) as { texts: unknown[]; travels: { routes: { bundles: { items: { texts_idx?: number }[] }[] }[] }[] };
    for (const bundle of stripped.travels[0]?.routes[0]?.bundles ?? []) delete bundle.items[0]?.texts_idx;
    const parsed = parseJourneys({ data: { offer: stripped } }, stations).journeys[0];
    // The offer's product names know four products, not the quiet coach's: that one falls back to its family.
    expect(parsed?.fares.map((fare) => fare.name).sort()).toEqual(["IQ01", "Infinita", "Infinita Bistró", "Inicial", "Inicial Superior"]);
  });

  it("counts a second leg as a transfer, and ends where the last leg ends", () => {
    const raw = structuredClone(SEARCH_FIXTURE) as { data: { offer: { travels: { routes: { legs: Record<string, unknown>[]; transfers: unknown[] }[] }[] } } };
    const route = raw.data.offer.travels[0]?.routes[0] as { legs: Record<string, unknown>[]; transfers: unknown[] };
    route.legs.push({
      service_name: "06999",
      departure_station: { _u_i_c_station_code: "71801", departure_timestamp: "2026-12-29T09:50:00+0100" },
      arrival_station: { _u_i_c_station_code: "65000", arrival_timestamp: "2026-12-29T11:00:00+0100" },
    });
    const journey = parseJourneys(raw, stations).journeys[0];
    expect(journey).toMatchObject({ transfers: 1, trains: ["06061", "06999"], arrivalTime: "11:00", destinationId: "65000" });
  });

  it("marks a journey that cannot be booked", () => {
    const raw = structuredClone(SEARCH_FIXTURE) as { data: { offer: { travels: { routes: { bundle_availability: { availability: boolean } }[] }[] } } };
    (raw.data.offer.travels[0]?.routes[1] as { bundle_availability: { availability: boolean } }).bundle_availability.availability = false;
    expect(parseJourneys(raw, stations).journeys.map((journey) => journey.bookable)).toEqual([true, false, true]);
  });

  it("has no cheapest price for a journey without a priced fare", () => {
    const raw = structuredClone(SEARCH_FIXTURE) as { data: { offer: { travels: { routes: { bundles: unknown[] }[] }[] } } };
    (raw.data.offer.travels[0]?.routes[0] as { bundles: unknown[] }).bundles = [];
    expect(parseJourneys(raw, stations).journeys[0]).toMatchObject({ fares: [], cheapestEur: null });
  });

  it("is an empty list when there is no offer or no travel, and upstream_changed for any other shape", () => {
    expect(parseJourneys({ data: {} }, stations)).toEqual({ journeys: [], fareTypes: [] });
    expect(parseJourneys({ data: { offer: { travels: [] } } }, stations)).toEqual({ journeys: [], fareTypes: [] });
    expect(() => parseJourneys({ data: { offer: "x" } }, stations)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseJourneys({ data: { offer: { travels: [{ routes: "x" }] } } }, stations)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseJourneys({ data: { offer: { travels: [{ routes: [{ legs: [] }] }] } } }, stations)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseJourneys("<html>", stations)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});
