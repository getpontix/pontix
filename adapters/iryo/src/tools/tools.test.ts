import { describe, expect, it, vi } from "vitest";
import { SEARCH_FIXTURE, STATIONS_FIXTURE } from "../__fixtures__/iryo.js";
import { parseJourneys, parseStations } from "../parse.js";
import type { IryoSession } from "../session.js";
import { checkDate, searchJourneysInput, searchJourneysTool } from "./search-journeys.js";
import { searchStationsInput, searchStationsTool } from "./search-stations.js";

const ctx = {} as never;
const stations = parseStations(STATIONS_FIXTURE);
const base = { originId: "X0000", destinationId: "71801", date: "2026-12-29" };

describe("iryo_search_stations", () => {
  const session = { stations: vi.fn(async () => stations) } as unknown as IryoSession;

  it("filters by name and names the stations of an all-stations group", async () => {
    const out = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "madrid todas" }), ctx)) as { total: number; stations: unknown[] };
    expect(out.total).toBe(1);
    expect(out.stations[0]).toMatchObject({
      id: "X0000",
      city: "Madrid",
      stations: [
        { id: "60000", name: "Madrid-Atocha" },
        { id: "17000", name: expect.stringContaining("Chamart") },
      ],
    });
    expect(out).toMatchObject({ attribution: expect.stringContaining("iryo") });
  });

  it("returns a single station without a group list, and trims to the limit", async () => {
    const one = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "barcelona" }), ctx)) as { stations: object[] };
    expect(one.stations[0]).toEqual({ id: "71801", name: "Barcelona-Sants", city: "Barcelona" });

    const limited = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "a", limit: 2 }), ctx)) as { total: number; stations: unknown[] };
    expect(limited.stations).toHaveLength(2);
    expect(limited.total).toBeGreaterThan(2);
  });

  it("rejects an empty query and an out-of-range limit", () => {
    expect(() => searchStationsInput.parse({ query: " " })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", limit: 0 })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", limit: 101 })).toThrow();
  });
});

describe("iryo_search_journeys", () => {
  it("returns the journeys, the fare types and the cheapest price over all of them", async () => {
    const journeys = vi.fn(async () => parseJourneys(SEARCH_FIXTURE, stations));
    const out = (await searchJourneysTool.execute({ journeys } as unknown as IryoSession, searchJourneysInput.parse(base), ctx)) as {
      total: number;
      cheapestEur: number | null;
      adults: number;
      fareTypes: unknown[];
    };
    expect(journeys).toHaveBeenCalledWith({ ...base, adults: 1 });
    expect(out.total).toBe(3);
    expect(out.adults).toBe(1);
    expect(out.cheapestEur).toBe(Math.min(...parseJourneys(SEARCH_FIXTURE, stations).journeys.map((journey) => journey.cheapestEur as number)));
    expect(out.fareTypes.length).toBeGreaterThan(0);
  });

  it("has no cheapest price when nothing is for sale", async () => {
    const session = { journeys: async () => ({ journeys: [], fareTypes: [] }) } as unknown as IryoSession;
    expect(await searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)).toMatchObject({ total: 0, cheapestEur: null });
  });

  it("passes the number of adults, and upper-cases a station id", async () => {
    const journeys = vi.fn(async () => ({ journeys: [], fareTypes: [] }));
    await searchJourneysTool.execute({ journeys } as unknown as IryoSession, searchJourneysInput.parse({ ...base, originId: "x0000", adults: 3 }), ctx);
    expect(journeys).toHaveBeenCalledWith({ ...base, adults: 3 });
  });

  it("validates the ids, the date format and the adults before any browser opens", () => {
    expect(() => searchJourneysInput.parse({ ...base, originId: "Barcelona Sants" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, destinationId: "1" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, date: "29/12/2026" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 0 })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 9 })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 1.5 })).toThrow();
    expect(searchJourneysInput.parse(base).adults).toBe(1);
  });

  it("rejects a date that does not exist without calling the session", async () => {
    expect(() => checkDate("2026-12-29")).not.toThrow();
    expect(() => checkDate("2026-02-30")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    const journeys = vi.fn();
    await expect(searchJourneysTool.execute({ journeys } as unknown as IryoSession, searchJourneysInput.parse({ ...base, date: "2026-13-01" }), ctx)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(journeys).not.toHaveBeenCalled();
  });

  it("goes end to end through a session on a fake browser, and a human check surfaces as such", async () => {
    const { fakeBrowser, html } = await import("../__fixtures__/fake-browser.js");
    const { createSession } = await import("../session.js");
    const browser = fakeBrowser({ "/assets/properties": html("<html>Just a moment</html>", 403) });
    const session = await createSession({ browser: browser.host } as never);
    await expect(searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)).rejects.toMatchObject({ code: "human_check_required" });
  });
});
