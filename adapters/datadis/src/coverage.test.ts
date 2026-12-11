import { describe, expect, it } from "vitest";
import { describeCoverage, expectedHours } from "./coverage.js";
import type { HourRecord } from "./shapes.js";

/** `hours` readings on one day, hours 0..hours-1. */
function day(date: string, hours: number): HourRecord[] {
  return Array.from({ length: hours }, (_, hour) => ({ date, hour, kwh: 0.1, real: true }));
}

describe("expectedHours", () => {
  it("is 24 on a normal day and 23 and 25 on the clock-change days of Spain", () => {
    expect(expectedHours("2026-11-03")).toBe(24);
    expect(expectedHours("2026-03-29")).toBe(23);
    expect(expectedHours("2026-10-25")).toBe(25);
    expect(expectedHours("2026-10-26")).toBe(24);
  });
});

describe("describeCoverage", () => {
  it("reports a three-day hole and a one-row day", () => {
    const records = [...day("2026-11-01", 24), ...day("2026-11-02", 24), ...day("2026-11-12", 24), ...day("2026-11-16", 1), ...day("2026-11-17", 24)];
    const coverage = describeCoverage(records, "2026-11-01");
    expect(coverage.firstDay).toBe("2026-11-01");
    expect(coverage.lastDay).toBe("2026-11-17");
    expect(coverage.missingDays).toEqual(["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-13", "2026-11-14", "2026-11-15"]);
    expect(coverage.missingDayCount).toBe(12);
    expect(coverage.incompleteDays).toEqual([{ date: "2026-11-16", hours: 1, expectedHours: 24 }]);
  });

  it("does not flag 23 rows on the spring day or 25 on the autumn day", () => {
    const records = [...day("2026-03-29", 23), ...day("2026-10-25", 25)];
    expect(describeCoverage(records, "2026-10-25").incompleteDays).toEqual([]);
    expect(describeCoverage(day("2026-03-29", 23), "2026-03-29").incompleteDays).toEqual([]);
    expect(describeCoverage(day("2026-10-25", 24), "2026-10-25").incompleteDays).toEqual([{ date: "2026-10-25", hours: 24, expectedHours: 25 }]);
  });

  it("treats days after the last day with data as not published, not missing", () => {
    const coverage = describeCoverage([...day("2026-12-01", 24), ...day("2026-12-02", 24)], "2026-12-01");
    expect(coverage.lastDay).toBe("2026-12-02");
    expect(coverage.missingDays).toEqual([]);
    expect(coverage.missingDayCount).toBe(0);
  });

  it("caps the list but not the count, and answers no data with nulls", () => {
    const sparse = [...day("2026-10-01", 24), ...day("2026-12-01", 24)];
    const coverage = describeCoverage(sparse, "2026-10-01");
    expect(coverage.missingDays).toHaveLength(31);
    expect(coverage.missingDayCount).toBe(60);
    expect(describeCoverage([], "2026-11-01")).toMatchObject({ firstDay: null, lastDay: null, missingDays: [] });
  });
});
