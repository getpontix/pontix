import { describe, expect, it } from "vitest";
import { GTFS_FIXTURE } from "./__fixtures__/gtfs.js";
import { compactDate, findStops, findTrips, fold, formatClock, parseGtfs, parseTime, runsOn } from "./gtfs.js";

const gtfs = parseGtfs(GTFS_FIXTURE);

describe("parseTime and formatClock", () => {
  it("reads single-digit hours and hours past 24", () => {
    expect(parseTime("8:30:00")).toBe(30_600);
    expect(parseTime("25:10:00")).toBe(90_600);
    expect(parseTime("")).toBeNull();
    expect(parseTime("8:75:00")).toBeNull();
  });

  it("writes HH:MM, marking the days past midnight", () => {
    expect(formatClock(30_600)).toBe("08:30");
    expect(formatClock(90_600)).toBe("01:10 (+1d)");
    expect(formatClock(0)).toBe("00:00");
  });
});

describe("fold and compactDate", () => {
  it("drops accents, case and punctuation", () => {
    expect(fold("  Madrid-Chamartín  Clara Campoamor ")).toBe("madrid chamartin clara campoamor");
  });

  it("accepts only real calendar days", () => {
    expect(compactDate("2026-12-09")).toBe("20261209");
    expect(compactDate("2026-02-30")).toBeNull();
    expect(compactDate("9/12/2026")).toBeNull();
  });
});

describe("parseGtfs", () => {
  it("keeps quoted names and puts stop times in stop order", () => {
    expect(gtfs.stops.get("31412")?.name).toBe("Alcalá de Henares, Estación");
    expect(gtfs.stopTimes.get("00100-WEEK")?.map((call) => call.stopId)).toEqual(["60000", "65000", "71801"]);
  });

  it("keeps hours past 24 and the pickup/drop-off flags", () => {
    const night = gtfs.stopTimes.get("00200-ALL");
    expect(night?.[1]?.arrival).toBe(25 * 3600 + 10 * 60);
    expect(gtfs.stopTimes.get("00500-NOSTOP")?.[0]?.pickUp).toBe(false);
  });

  it("reads the span of the timetable", () => {
    expect([gtfs.firstDay, gtfs.lastDay]).toEqual(["20261201", "20261231"]);
  });

  it("counts only added days in the span, not removed ones", () => {
    const calendarDates = [
      "service_id,date,exception_type",
      "WEEK,20270101,2",
      "WEEK,20261120,2",
      "SAT,20270105,1",
    ].join("\n");
    const spanned = parseGtfs({ ...GTFS_FIXTURE, calendar_dates: calendarDates });
    expect([spanned.firstDay, spanned.lastDay]).toEqual(["20261201", "20270105"]);

    const onlyRemovals = parseGtfs({ ...GTFS_FIXTURE, calendar_dates: "service_id,date,exception_type\nWEEK,20270101,2\n" });
    expect([onlyRemovals.firstDay, onlyRemovals.lastDay]).toEqual(["20261201", "20261231"]);
  });

  it("copes with a feed that has no calendar_dates at all", () => {
    const { calendar_dates: _dropped, ...rest } = GTFS_FIXTURE;
    expect(parseGtfs(rest).exceptions.size).toBe(0);
  });
});

describe("runsOn", () => {
  it("follows the weekday flags inside the date range", () => {
    expect(runsOn(gtfs, "WEEK", "20261207")).toBe(true);
    expect(runsOn(gtfs, "WEEK", "20261212")).toBe(false);
    expect(runsOn(gtfs, "WEEK", "20270105")).toBe(false);
  });

  it("lets calendar_dates remove a day and add one", () => {
    expect(runsOn(gtfs, "WEEK", "20261209")).toBe(false);
    expect(runsOn(gtfs, "SAT", "20261212")).toBe(true);
    expect(runsOn(gtfs, "SAT", "20261213")).toBe(false);
  });

  it("does not run a service nobody defined", () => {
    expect(runsOn(gtfs, "GHOST", "20261207")).toBe(false);
  });
});

describe("findStops", () => {
  it("matches an id exactly", () => {
    expect(findStops(gtfs, "71801").map((stop) => stop.name)).toEqual(["Barcelona-Sants"]);
  });

  it("matches words in any order, ignoring case and accents", () => {
    expect(findStops(gtfs, "chamartin madrid").map((stop) => stop.id)).toEqual(["17000"]);
    expect(findStops(gtfs, "ALCALA").map((stop) => stop.id)).toEqual(["31412"]);
  });

  it("lists every station of a city, those that start with it first", () => {
    expect(findStops(gtfs, "madrid").map((stop) => stop.id)).toEqual(["17000", "60000"]);
  });

  it("lets an exact name stand alone", () => {
    expect(findStops(gtfs, "Cadiz").map((stop) => stop.id)).toEqual(["11111"]);
  });

  it("finds nothing for an unknown station or an empty query", () => {
    expect(findStops(gtfs, "Atlantis")).toEqual([]);
    expect(findStops(gtfs, "  ")).toEqual([]);
  });
});

describe("findTrips", () => {
  const atocha = findStops(gtfs, "60000");
  const barcelona = findStops(gtfs, "71801");

  it("lists trips in departure order, with the times at the two stations", () => {
    const options = findTrips(gtfs, atocha, barcelona, "20261207");
    expect(options.map((option) => [option.trip.shortName, option.departure, option.arrival])).toEqual([
      ["00400", 6 * 3600 + 5 * 60, 8 * 3600 + 50 * 60],
      ["00100", 8 * 3600, 11 * 3600 + 15 * 60],
    ]);
    expect(options[1]?.finalStop?.name).toBe("Barcelona-Sants");
  });

  it("keeps only trips where the origin comes before the destination", () => {
    const options = findTrips(gtfs, barcelona, atocha, "20261207");
    expect(options.map((option) => option.trip.shortName)).toEqual(["00101"]);
  });

  it("skips a trip that does not take up at the origin", () => {
    const shortNames = findTrips(gtfs, atocha, barcelona, "20261207").map((option) => option.trip.shortName);
    expect(shortNames).not.toContain("00500");
  });

  it("returns a trip that arrives after midnight with its real arrival second", () => {
    const chamartin = findStops(gtfs, "17000");
    const [night] = findTrips(gtfs, chamartin, barcelona, "20261207");
    expect(night?.arrival).toBe(25 * 3600 + 10 * 60);
  });

  it("honours a service removed on one date", () => {
    const options = findTrips(gtfs, atocha, barcelona, "20261209");
    expect(options.map((option) => option.trip.shortName)).toEqual([]);
  });

  it("honours a service added on a day its calendar excludes", () => {
    const options = findTrips(gtfs, atocha, barcelona, "20261212");
    expect(options.map((option) => option.trip.shortName)).toEqual(["00300"]);
  });

  it("finds nothing on a day outside the timetable, or for two stations no train joins", () => {
    expect(findTrips(gtfs, atocha, barcelona, "20270301")).toEqual([]);
    expect(findTrips(gtfs, findStops(gtfs, "Zaragoza"), findStops(gtfs, "Cádiz"), "20261207")).toEqual([]);
  });

  it("accepts several stations for one city", () => {
    const madrid = findStops(gtfs, "madrid");
    const options = findTrips(gtfs, madrid, barcelona, "20261207");
    expect(options.map((option) => option.origin.id)).toEqual(["60000", "60000", "17000"]);
  });
});
