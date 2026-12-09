import { describe, expect, it, vi } from "vitest";
import { GTFS_FIXTURE } from "../__fixtures__/gtfs.js";
import { parseGtfs } from "../gtfs.js";
import type { RenfeSession } from "../session.js";
import { searchStations, searchStationsInput, searchStationsTool } from "./search-stations.js";

const gtfs = parseGtfs(GTFS_FIXTURE);
const input = (query: string, limit?: number) => searchStationsInput.parse({ query, ...(limit === undefined ? {} : { limit }) });

describe("searchStations", () => {
  it("finds a station whatever the case and accents, and carries the attribution", () => {
    const out = searchStations(gtfs, input("CHAMARTIN"));
    expect(out).toEqual({
      attribution: "Data: Renfe (CC BY 4.0)",
      total: 1,
      stations: [{ id: "17000", name: "Madrid-Chamartín-Clara Campoamor" }],
    });
  });

  it("reports the total and trims the list to the limit", () => {
    const out = searchStations(gtfs, input("madrid", 1));
    expect(out.total).toBe(2);
    expect(out.stations).toHaveLength(1);
  });

  it("answers an unknown station with an empty list, not an error", () => {
    expect(searchStations(gtfs, input("Atlantis"))).toMatchObject({ total: 0, stations: [] });
  });

  it("rejects an empty query and a silly limit", () => {
    expect(() => searchStationsInput.parse({ query: "  " })).toThrow();
    expect(() => searchStationsInput.parse({ query: "a", limit: 500 })).toThrow();
  });
});

describe("the tool", () => {
  it("is read-only, carries no third-party data, and says where the data comes from in both languages", () => {
    expect(searchStationsTool.readOnly).toBe(true);
    expect(searchStationsTool.thirdPartyData).toBeUndefined();
    expect(searchStationsTool.description).toContain("CC BY 4.0");
    expect(searchStationsTool.descriptions?.["es"]).toContain("CC BY 4.0");
  });

  it("reads the session's timetable", async () => {
    const timetable = vi.fn(async () => gtfs);
    const session = { timetable } as unknown as RenfeSession;
    const out = (await searchStationsTool.execute(session, input("sants"), {} as never)) as { total: number };
    expect(out.total).toBe(1);
    expect(timetable).toHaveBeenCalledOnce();
  });
});
