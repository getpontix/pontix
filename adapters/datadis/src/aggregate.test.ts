import { describe, expect, it } from "vitest";
import { CONSUMPTION_NOVEMBER, CONSUMPTION_OCTOBER, DAY_KWH } from "./__fixtures__/payloads.js";
import { round3, summarise } from "./aggregate.js";
import { toHourRecords } from "./parse.js";

const november = toHourRecords(CONSUMPTION_NOVEMBER, "2026-11");
const october = toHourRecords(CONSUMPTION_OCTOBER, "2026-10");

describe("summarise", () => {
  it("sums by day, with real and estimated counts per day", () => {
    const { periods, totals } = summarise([...october, ...november], "day");
    expect(periods).toEqual([
      { period: "2026-10-31", kwh: DAY_KWH, realCount: 24, estimatedCount: 0 },
      { period: "2026-11-01", kwh: DAY_KWH, realCount: 24, estimatedCount: 0 },
      { period: "2026-11-02", kwh: DAY_KWH, realCount: 20, estimatedCount: 4 },
    ]);
    expect(totals).toEqual({ kwh: round3(DAY_KWH * 3), hours: 72, realCount: 68, estimatedCount: 4 });
  });

  it("sums by month", () => {
    const { periods } = summarise([...october, ...november], "month");
    expect(periods).toEqual([
      { period: "2026-10", kwh: DAY_KWH, realCount: 24, estimatedCount: 0 },
      { period: "2026-11", kwh: round3(DAY_KWH * 2), realCount: 44, estimatedCount: 4 },
    ]);
  });

  it("lists every hour by the hour it starts, in local time", () => {
    const { periods } = summarise(november.filter((record) => record.date === "2026-11-01"), "hour");
    expect(periods).toHaveLength(24);
    expect(periods[0]).toMatchObject({ period: "2026-11-01T00:00", kwh: 0.25 });
    expect(periods[20]).toMatchObject({ period: "2026-11-01T20:00", kwh: 1.5 });
    expect(periods[23]?.period).toBe("2026-11-01T23:00");
  });

  it("keeps the repeated hour of a 25-hour day as a row of its own", () => {
    const records = [
      { date: "2026-10-25", hour: 2, kwh: 0.25, real: true },
      { date: "2026-10-25", hour: 2, kwh: 0.6, real: true, repeated: true as const },
    ];
    expect(summarise(records, "hour").periods.map((p) => p.period)).toEqual(["2026-10-25T02:00", "2026-10-25T02:00#2"]);
    expect(summarise(records, "day").periods).toEqual([{ period: "2026-10-25", kwh: 0.85, realCount: 2, estimatedCount: 0 }]);
  });

  it("averages each hour of the day and finds the busiest", () => {
    const { byHourOfDay, busiestHour } = summarise(november, "day");
    expect(byHourOfDay).toHaveLength(24);
    expect(byHourOfDay[8]).toEqual({ hour: 8, avgKwh: 0.8 });
    expect(byHourOfDay[21]).toEqual({ hour: 21, avgKwh: 1.5 });
    expect(busiestHour).toBe(20);
  });

  it("answers an empty range with zeros and no busiest hour", () => {
    const summary = summarise([], "day");
    expect(summary.totals).toEqual({ kwh: 0, hours: 0, realCount: 0, estimatedCount: 0 });
    expect(summary.periods).toEqual([]);
    expect(summary.busiestHour).toBeNull();
    expect(summary.byHourOfDay.every((entry) => entry.avgKwh === null)).toBe(true);
  });

  it("rounds only the finished sum, to three decimals", () => {
    const records = Array.from({ length: 3 }, (_, hour) => ({ date: "2026-11-01", hour, kwh: 0.1234, real: true }));
    expect(summarise(records, "day").totals.kwh).toBe(0.37);
  });
});
