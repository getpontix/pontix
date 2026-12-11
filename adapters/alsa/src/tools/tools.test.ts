import type { AdapterContext } from "@pontix/core/adapter";
import { describe, expect, it, vi } from "vitest";
import { DESTINATIONS_FIXTURE, HOME_HTML_FIXTURE, JOURNEYS_FIXTURE, ORIGINS_FIXTURE, PACKAGES_FIXTURE } from "../__fixtures__/alsa.js";
import { fakeBrowser, html, json } from "../__fixtures__/fake-browser.js";
import { parseJourneys, parsePackages, parseStations } from "../parse.js";
import { createSession, type AlsaSession } from "../session.js";
import { getFarePackagesInput, getFarePackagesTool } from "./get-fare-packages.js";
import { checkDate, searchJourneysInput, searchJourneysTool } from "./search-journeys.js";
import { searchStationsInput, searchStationsTool } from "./search-stations.js";

const ctx = {} as never;
const base = { originId: "425", destinationId: "5555", date: "2026-12-12" };

describe("alsa_search_stations", () => {
  const stations = vi.fn(async (_originId?: string) => parseStations(ORIGINS_FIXTURE));
  const session = { stations } as unknown as AlsaSession;

  it("filters the origins client-side and carries a group's stops", async () => {
    const out = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "madrid" }), ctx)) as { total: number; stations: unknown[] };
    expect(stations).toHaveBeenLastCalledWith(undefined);
    expect(out.total).toBe(1);
    expect(out.stations[0]).toMatchObject({ id: "90155", stops: [{ id: "5555", name: "Aeropuerto Madrid - Barajas T4" }, { id: "10007" }, { id: "6156" }] });
    expect(out).toMatchObject({ attribution: expect.stringContaining("ALSA") });
  });

  it("asks for the destinations of an origin when given one, and trims to the limit", async () => {
    stations.mockResolvedValueOnce(parseStations(DESTINATIONS_FIXTURE));
    const out = (await searchStationsTool.execute(session, searchStationsInput.parse({ query: "a", originId: "425", limit: 1 }), ctx)) as { total: number; stations: unknown[] };
    expect(stations).toHaveBeenLastCalledWith("425");
    expect(out.stations).toHaveLength(1);
    expect(out.total).toBeGreaterThan(1);
  });

  it("rejects an empty query and a non-numeric origin id", () => {
    expect(() => searchStationsInput.parse({ query: " " })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", originId: "x1" })).toThrow();
  });
});

describe("alsa_search_journeys", () => {
  it("returns the journeys and the cheapest price over all of them", async () => {
    const journeys = vi.fn(async () => parseJourneys(JOURNEYS_FIXTURE));
    const out = (await searchJourneysTool.execute({ journeys } as unknown as AlsaSession, searchJourneysInput.parse(base), ctx)) as {
      total: number;
      cheapestEur: number | null;
      adults: number;
    };
    expect(journeys).toHaveBeenCalledWith({ ...base, adults: 1 });
    expect(out.total).toBe(3);
    expect(out.adults).toBe(1);
    expect(out.cheapestEur).toBe(Math.min(...parseJourneys(JOURNEYS_FIXTURE).map((j) => j.cheapestEur as number)));
  });

  it("has no cheapest price when nothing is for sale", async () => {
    const session = { journeys: async () => [] } as unknown as AlsaSession;
    expect(await searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)).toMatchObject({ total: 0, cheapestEur: null });
  });

  it("validates the ids, the date format and the passengers before any browser opens", async () => {
    expect(() => searchJourneysInput.parse({ ...base, originId: "Santander" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, date: "12/12/2026" })).toThrow();
    expect(() => searchJourneysInput.parse({ ...base, adults: 0 })).toThrow();
    expect(() => checkDate("2026-02-31")).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    const journeys = vi.fn();
    await expect(
      searchJourneysTool.execute({ journeys } as unknown as AlsaSession, searchJourneysInput.parse({ ...base, date: "2026-13-01" }), ctx),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(journeys).not.toHaveBeenCalled();
  });

  it("runs end to end against a fake browser", async () => {
    const browser = fakeBrowser({
      SearchJourneysAction: html("ok"),
      GetJourneyListResource: json(JOURNEYS_FIXTURE),
      "/": html(HOME_HTML_FIXTURE),
    });
    const session = await createSession({ browser: browser.host } as unknown as AdapterContext);
    const out = (await searchJourneysTool.execute(session, searchJourneysInput.parse(base), ctx)) as { journeys: { departureTime: string }[] };
    expect(out.journeys.map((j) => j.departureTime)).toEqual(["00:45", "08:00", "15:30"]);
    expect(browser.pages).toHaveLength(1);
  });
});

describe("alsa_get_fare_packages", () => {
  it("passes the search and the journey index through", async () => {
    const farePackages = vi.fn(async () => parsePackages(PACKAGES_FIXTURE));
    const out = (await getFarePackagesTool.execute({ farePackages } as unknown as AlsaSession, getFarePackagesInput.parse({ ...base, journeyIndex: 2 }), ctx)) as {
      total: number;
      journeyIndex: number;
    };
    expect(farePackages).toHaveBeenCalledWith({ ...base, adults: 1 }, 2);
    expect(out).toMatchObject({ total: 3, journeyIndex: 2 });
  });

  it("requires a non-negative whole journey index", () => {
    expect(() => getFarePackagesInput.parse(base)).toThrow();
    expect(() => getFarePackagesInput.parse({ ...base, journeyIndex: -1 })).toThrow();
    expect(() => getFarePackagesInput.parse({ ...base, journeyIndex: 1.5 })).toThrow();
  });
});
