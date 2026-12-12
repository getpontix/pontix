import { describe, expect, it, vi } from "vitest";
import { LOCATIONS_FIXTURE, SEARCH_FIXTURE } from "../__fixtures__/trainline.js";
import { parseJourneys, parseStations } from "../parse.js";
import type { TrainlineSession } from "../session.js";
import { checkDate, searchJourneysInput, searchJourneysTool } from "./search-journeys.js";
import { searchStationsInput, searchStationsTool } from "./search-stations.js";

const ctx = {} as never;
const stations = parseStations(LOCATIONS_FIXTURE);
const base = { originId: "urn:trainline:generic:loc:6663", destinationId: "urn:trainline:generic:loc:6617", date: "2026-12-29" };

describe("trainline_search_stations", () => {
  it("passes the query to the session and returns the places with the source line", async () => {
    const session = { stations: vi.fn(async () => stations) } as unknown as TrainlineSession;
    const out = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: " madrid " }), ctx)) as { total: number; stations: { id: string }[]; attribution: string };

    expect(session.stations).toHaveBeenCalledWith("madrid");
    expect(out.total).toBe(4);
    expect(out.stations[0]).toEqual({ id: "urn:trainline:generic:loc:6663", name: "Madrid", type: "city", country: "ES" });
    expect(out.attribution).toContain("Trainline");
  });

  it("trims to the limit but reports the total", async () => {
    const session = { stations: async () => stations } as unknown as TrainlineSession;
    const out = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "madrid", limit: 2 }), ctx)) as { total: number; stations: unknown[] };
    expect(out.stations).toHaveLength(2);
    expect(out.total).toBe(4);
  });

  it("rejects an empty query and an out-of-range limit", () => {
    expect(() => searchStationsInput.parse({ query: " " })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", limit: 0 })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", limit: 51 })).toThrow();
    expect(searchStationsInput.parse({ query: "a" }).limit).toBe(10);
  });
});

describe("trainline_search_journeys", () => {
  const search = { ...base, time: "00:00", adults: 1 };

  it("returns the journeys, the fare types and the cheapest price over all of them", async () => {
    const journeys = vi.fn(async () => parseJourneys(SEARCH_FIXTURE));
    const out = (await searchJourneysTool.execute({ journeys } as unknown as TrainlineSession, searchJourneysInput.parse(base), ctx)) as {
      total: number;
      cheapestEur: number | null;
      adults: number;
      time: string;
      fareTypes: unknown[];
    };
    expect(journeys).toHaveBeenCalledWith(search);
    expect(out).toMatchObject({ total: 4, adults: 1, time: "00:00", cheapestEur: 31.15 });
    expect(out.fareTypes.length).toBeGreaterThan(0);
  });

  it("has no cheapest price when nothing is for sale", async () => {
    const session = { journeys: async () => ({ journeys: [], fareTypes: [] }) } as unknown as TrainlineSession;
    expect(await searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)).toMatchObject({ total: 0, cheapestEur: null });
  });

  it("takes an id as the urn or as its number, and passes the time and the number of adults", async () => {
    const journeys = vi.fn(async () => ({ journeys: [], fareTypes: [] }));
    const input = searchJourneysInput.parse({ ...base, originId: "6663", destinationId: " 6617 ", time: "18:45", adults: 3 });
    await searchJourneysTool.execute({ journeys } as unknown as TrainlineSession, input, ctx);
    expect(journeys).toHaveBeenCalledWith({ ...base, time: "18:45", adults: 3 });
  });

  it("validates the ids, the date, the time and the adults before any browser opens", () => {
    expect(() => searchJourneysInput.parse({ ...base, originId: "Madrid" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, originId: "urn:trainline:ilsa:loc:60000" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, destinationId: "" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, date: "29/12/2026" })).toThrow();
    for (const time of ["24:00", "7:30", "12:60", "noon"]) expect(() => searchJourneysInput.parse({ ...base, time }), time).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 0 })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 9 })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 1.5 })).toThrow();
    expect(searchJourneysInput.parse(base)).toMatchObject({ time: "00:00", adults: 1 });
  });

  it("rejects a date that does not exist without calling the session", async () => {
    expect(() => checkDate("2026-12-29")).not.toThrow();
    expect(() => checkDate("2026-02-30")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    const journeys = vi.fn();
    await expect(searchJourneysTool.execute({ journeys } as unknown as TrainlineSession, searchJourneysInput.parse({ ...base, date: "2026-13-01" }), ctx)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(journeys).not.toHaveBeenCalled();
  });

  it("says what a caller must know: no account, the carriers compared, Trainline's prices and fee, the real browser and the check", () => {
    for (const text of [searchJourneysTool.description, searchJourneysTool.descriptions?.["es"] ?? ""]) expect(text.length).toBeGreaterThan(0);
    const english = searchJourneysTool.description;
    for (const part of ["Needs no account", "Renfe, iryo, Ouigo", "Trainline's", "booking fee", "real browser", "human_check_required"]) expect(english).toContain(part);
    const spanish = searchJourneysTool.descriptions?.["es"] ?? "";
    for (const part of ["No necesita cuenta", "Renfe, iryo, Ouigo", "comisión", "navegador real", "human_check_required"]) expect(spanish).toContain(part);
  });

  it("goes end to end through a session on a fake browser: an HTML answer is the human check", async () => {
    const { fakeBrowser, html } = await import("../__fixtures__/fake-browser.js");
    const { createSession } = await import("../session.js");
    const browser = fakeBrowser({ "/book/results": html(`<script>window.__VERSION__="4.48.33188"</script>`), "/api/journey-search/": html("<html>Blocked</html>", 403) });
    const session = await createSession({ browser: browser.host } as never);
    await expect(searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)).rejects.toMatchObject({ code: "human_check_required" });
  });
});
