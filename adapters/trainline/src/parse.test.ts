import { describe, expect, it } from "vitest";
import { LOCATIONS_FIXTURE, SEARCH_FIXTURE } from "./__fixtures__/trainline.js";
import { carrierName, parseDuration, parseJourneys, parseStations } from "./parse.js";

type Obj = Record<string, unknown>;
const clone = (): { data: { journeySearch: Obj; carriers: Obj } & Obj } => structuredClone(SEARCH_FIXTURE) as never;

describe("parseStations", () => {
  it("reads the id, name, type and country of each place, and skips an entry with no code or no name", () => {
    const list = parseStations({ searchLocations: [...(LOCATIONS_FIXTURE as { searchLocations: unknown[] }).searchLocations, { name: "No code" }, { code: "urn:x" }, "nope"] });
    expect(list.map((station) => station.id)).toEqual([
      "urn:trainline:generic:loc:6663",
      "urn:trainline:generic:loc:4916",
      "urn:trainline:generic:loc:4917",
      "urn:trainline:generic:loc:11111",
    ]);
    expect(list[0]).toEqual({ id: "urn:trainline:generic:loc:6663", name: "Madrid", type: "city", country: "ES" });
    expect(list[3]).toEqual({ id: "urn:trainline:generic:loc:11111", name: "Madrid Airport", type: "airport" });
  });

  it("is an empty list for no match and upstream_changed for another shape", () => {
    expect(parseStations({ searchLocations: [] })).toEqual([]);
    expect(() => parseStations({ locations: [] })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseStations(null)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseDuration and carrierName", () => {
  it("reads ISO durations, with or without hours, minutes or days", () => {
    expect(parseDuration("PT3H16M")).toBe(196);
    expect(parseDuration("PT45M")).toBe(45);
    expect(parseDuration("PT2H")).toBe(120);
    expect(parseDuration("P1DT1H")).toBe(1500);
    expect(parseDuration("PT")).toBeNull();
    expect(parseDuration(undefined)).toBeNull();
  });

  it("names iryo's company by its brand and leaves the others alone", () => {
    expect(carrierName("ILSA")).toBe("iryo");
    expect(carrierName("Renfe")).toBe("Renfe");
    expect(carrierName("OUIGO")).toBe("OUIGO");
  });
});

describe("parseJourneys", () => {
  const { journeys, fareTypes } = parseJourneys(SEARCH_FIXTURE);

  it("lists the journeys in departure order, numbered from 1, with local times and station names", () => {
    expect(journeys.map((journey) => [journey.index, journey.departureTime, journey.arrivalTime])).toEqual([
      [1, "06:09", "09:25"],
      [2, "06:27", "09:50"],
      [3, "06:40", "09:45"],
      [4, "09:22", "12:39"],
    ]);
    expect(journeys[0]).toMatchObject({ departureDate: "2026-12-29", arrivalDate: "2026-12-29", originName: "Madrid Atocha", destinationName: "Barcelona Sants" });
  });

  it("names the carrier of each leg, calling ILSA iryo, with the service and train number", () => {
    expect(journeys.map((journey) => journey.carriers)).toEqual([["iryo"], ["Renfe"], ["OUIGO"], ["iryo"]]);
    expect(journeys.map((journey) => journey.trains)).toEqual([["iryo 06061"], ["AVE 03063"], ["OUIGO España 06461"], ["iryo 06091"]]);
  });

  it("counts changes from the legs and the duration in minutes", () => {
    expect(journeys.every((journey) => journey.changes === 0)).toBe(true);
    expect(journeys.map((journey) => journey.durationMinutes)).toEqual([196, 203, 185, 197]);
  });

  it("lists every fare of the section, cheapest first, with the cheapest price and the limited flag", () => {
    expect(journeys[1]?.fares.map((fare) => [fare.name, fare.priceEur])).toEqual([
      ["Básico", 31.15],
      ["Elige", 34.85],
      ["Elige Confort", 72.85],
      ["Prémium", 93.05],
    ]);
    expect(journeys[1]?.cheapestEur).toBe(31.15);
    expect(journeys[2]?.cheapestEur).toBe(33);
    for (const journey of journeys) {
      const prices = journey.fares.map((fare) => fare.priceEur);
      expect(prices).toEqual([...prices].sort((a, b) => a - b));
      expect(journey.bookable).toBe(true);
    }
    expect(journeys[3]?.fares.filter((fare) => fare.limited).map((fare) => fare.name)).toEqual(["Infinita", "Infinita Bistró"]);
    expect(journeys[0]?.fares.some((fare) => fare.limited)).toBe(false);
  });

  it("says once what each fare is called and includes", () => {
    const names = fareTypes.map((type) => type.name);
    expect(names).toEqual(expect.arrayContaining(["Inicial", "Básico", "Elige", "OUIGO Plus"]));
    expect(new Set(names).size).toBe(names.length);
    expect(fareTypes.find((type) => type.name === "Inicial")?.description).toContain("Billete no reembolsable");
  });

  it("marks a journey with no fares as not bookable and gives it no cheapest price", () => {
    const answer = clone();
    for (const section of Object.values(answer.data.journeySearch["sections"] as Record<string, Obj>)) section["alternatives"] = [];
    const none = parseJourneys(answer);
    expect(none.journeys).toHaveLength(4);
    expect(none.journeys.every((journey) => !journey.bookable && journey.fares.length === 0 && journey.cheapestEur === null)).toBe(true);
    expect(none.fareTypes).toEqual([]);
  });

  it("sums the cheapest fare of each section for a journey sold as several tickets, with a change per extra leg", () => {
    const answer = clone();
    const search = answer.data.journeySearch;
    const first = Object.values(search["journeys"] as Record<string, Obj>)[0] as Obj;
    const sections = search["sections"] as Record<string, Obj>;
    const legs = search["legs"] as Record<string, Obj>;
    const second = structuredClone(Object.values(legs).find((leg) => leg["id"] === (first["legs"] as string[])[0])) as Obj;
    second["id"] = "leg-extra";
    second["timetableId"] = "09999";
    second["transportDesignation"] = "AVE";
    second["carrier"] = Object.keys(answer.data.carriers).find((id) => (answer.data.carriers[id] as Obj)["name"] === "Renfe");
    legs["leg-extra"] = second;
    first["legs"] = [...(first["legs"] as string[]), "leg-extra"];
    first["arriveAt"] = "2026-12-29T11:00:00+01:00";
    sections["section-extra"] = { id: "section-extra", alternatives: [(Object.values(sections)[1] as { alternatives: string[] }).alternatives[0]] };
    first["sections"] = [...(first["sections"] as string[]), "section-extra"];

    const joined = parseJourneys(answer).journeys.find((journey) => journey.trains.length === 2);
    expect(joined).toMatchObject({ changes: 1, carriers: ["iryo", "Renfe"], trains: ["iryo 06061", "AVE 09999"], arrivalTime: "11:00" });
    expect(joined?.fares).toEqual([{ name: "Inicial + Básico", priceEur: 66.16, limited: false }]);
    expect(joined?.cheapestEur).toBe(66.16);
  });

  it("is an empty list for a day with no journey and upstream_changed when the answer is not a search", () => {
    const answer = clone();
    answer.data.journeySearch["journeys"] = {};
    expect(parseJourneys(answer)).toEqual({ journeys: [], fareTypes: [] });
    expect(() => parseJourneys({ data: {} })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseJourneys({ data: { journeySearch: { journeys: [] } } })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseJourneys("<html>")).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("is upstream_changed when a journey points to a leg or times that are not there", () => {
    const missingLeg = clone();
    ((Object.values(missingLeg.data.journeySearch["journeys"] as Record<string, Obj>)[0] as Obj)["legs"] as string[]).push("leg-nowhere");
    expect(() => parseJourneys(missingLeg)).toThrow(expect.objectContaining({ code: "upstream_changed" }));

    const noTimes = clone();
    const journey = Object.values(noTimes.data.journeySearch["journeys"] as Record<string, Obj>)[0] as Obj;
    delete journey["departAt"];
    for (const leg of Object.values(noTimes.data.journeySearch["legs"] as Record<string, Obj>)) delete leg["departAt"];
    expect(() => parseJourneys(noTimes)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});
