import { describe, expect, it } from "vitest";
import { GTFS_FIXTURE } from "../__fixtures__/gtfs.js";
import { parseGtfs } from "../gtfs.js";
import { searchTrips, searchTripsInput, searchTripsTool } from "./search-trips.js";

const gtfs = parseGtfs(GTFS_FIXTURE);
const run = (origin: string, destination: string, date: string, limit?: number) =>
  searchTrips(gtfs, searchTripsInput.parse({ origin, destination, date, ...(limit === undefined ? {} : { limit }) }));

describe("searchTrips", () => {
  it("lists the trips between two stations by name, earliest first", () => {
    const out = run("Madrid-Puerta de Atocha", "barcelona sants", "2026-12-07");
    expect(out.attribution).toBe("Data: Renfe (CC BY 4.0)");
    expect(out.origin).toEqual(["Madrid-Puerta de Atocha"]);
    expect(out.trips).toEqual([
      {
        tripId: "00400-WEEK",
        trainNumber: "00400",
        service: "AVE",
        from: { id: "60000", name: "Madrid-Puerta de Atocha", departs: "06:05" },
        to: { id: "71801", name: "Barcelona-Sants", arrives: "08:50" },
        durationMinutes: 165,
        headingTo: "Barcelona-Sants",
      },
      expect.objectContaining({
        tripId: "00100-WEEK",
        from: expect.objectContaining({ departs: "08:00" }),
        to: expect.objectContaining({ arrives: "11:15" }),
        durationMinutes: 195,
      }),
    ]);
    expect(out.total).toBe(2);
    expect(out).not.toHaveProperty("note");
  });

  it("accepts station ids", () => {
    expect(run("60000", "71801", "2026-12-07").total).toBe(2);
  });

  it("covers every station of a city and says which ones it used", () => {
    const out = run("madrid", "barcelona", "2026-12-07");
    expect(out.origin).toEqual(["Madrid-Chamartín-Clara Campoamor", "Madrid-Puerta de Atocha"]);
    expect(out.trips.map((trip) => trip.trainNumber)).toEqual(["00400", "00100", "00200"]);
  });

  it("writes an arrival after midnight as the next day, and keeps the duration right", () => {
    const out = run("Chamartín", "Barcelona", "2026-12-07");
    expect(out.trips[0]).toMatchObject({
      trainNumber: "00200",
      service: "Larga Distancia Nocturno",
      from: { departs: "23:30" },
      to: { arrives: "01:10 (+1d)" },
      durationMinutes: 100,
    });
  });

  it("only lists trips where the origin comes before the destination", () => {
    expect(run("Barcelona", "Atocha", "2026-12-07").trips.map((trip) => trip.trainNumber)).toEqual(["00101"]);
  });

  it("follows calendar_dates: a removed service is gone, an added one appears", () => {
    expect(run("Atocha", "Barcelona", "2026-12-09").total).toBe(0);
    expect(run("Atocha", "Barcelona", "2026-12-12").trips.map((trip) => trip.trainNumber)).toEqual(["00300"]);
  });

  it("limits the list but still reports the total", () => {
    const out = run("madrid", "barcelona", "2026-12-07", 1);
    expect(out.trips).toHaveLength(1);
    expect(out.total).toBe(3);
  });

  it("explains an empty answer inside the timetable", () => {
    const out = run("Zaragoza", "Cádiz", "2026-12-07");
    expect(out.trips).toEqual([]);
    expect(out.note).toMatch(/No train in Renfe's open timetable/);
  });

  it("explains an empty answer outside the timetable, with its span", () => {
    const out = run("Atocha", "Barcelona", "2027-03-01");
    expect(out.note).toMatch(/outside.*20261201 to 20261231/);
  });

  it("names the unknown station and points to the search tool", () => {
    expect(() => run("Atlantis", "Barcelona", "2026-12-07")).toThrow(/origin "Atlantis".*renfe_search_stations/);
    expect(() => run("Atocha", "Narnia", "2026-12-07")).toThrow(/destination "Narnia"/);
  });

  it("refuses something that is not a date", () => {
    expect(() => run("Atocha", "Barcelona", "mañana")).toThrow(/YYYY-MM-DD/);
    expect(() => run("Atocha", "Barcelona", "2026-02-30")).toThrow(/YYYY-MM-DD/);
  });

  it("refuses a query so short it means most of the network", () => {
    const many = [
      "stop_id,stop_name",
      ...Array.from({ length: 30 }, (_, index) => `S${index},Estación ${index}`),
    ].join("\n");
    const wide = parseGtfs({ ...GTFS_FIXTURE, stops: many });
    expect(() =>
      searchTrips(wide, searchTripsInput.parse({ origin: "estacion", destination: "S1", date: "2026-12-07" })),
    ).toThrow(/30 stations/);
  });
});

describe("the tool", () => {
  it("is read-only and cached for minutes, with attribution in both languages", () => {
    expect(searchTripsTool.readOnly).toBe(true);
    expect(searchTripsTool.cacheTtlMs).toBeGreaterThan(0);
    expect(searchTripsTool.description).toContain("CC BY 4.0");
    expect(searchTripsTool.descriptions?.["es"]).toContain("CC BY 4.0");
  });
});
