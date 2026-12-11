import { describe, expect, it } from "vitest";
import { resolveRange } from "./range.js";

const NOW = new Date("2026-12-11T10:00:00Z");

describe("the month range", () => {
  it("defaults to last month and this one", () => {
    expect(resolveRange(undefined, undefined, NOW)).toEqual({ from: "2026-11", to: "2026-12", months: ["2026-11", "2026-12"] });
  });

  it("starts the month before `to` when only `to` is given, across a year end", () => {
    expect(resolveRange(undefined, "2026-01", NOW).months).toEqual(["2025-12", "2026-01"]);
  });

  it("ends this month when only `from` is given", () => {
    expect(resolveRange("2026-10", undefined, NOW).months).toEqual(["2026-10", "2026-11", "2026-12"]);
  });

  it("uses Spanish time for the current month, not the server's", () => {
    // 23:30 UTC on 30 November is already 1 December in Madrid.
    expect(resolveRange(undefined, undefined, new Date("2026-11-30T23:30:00Z")).to).toBe("2026-12");
  });

  it("refuses from after to, and a month in the future", () => {
    expect(() => resolveRange("2026-11", "2026-10", NOW)).toThrowError(/after/);
    expect(() => resolveRange("2026-11", "2027-01", NOW)).toThrowError(/future/);
  });

  it("refuses a start more than two years back, and says which month is the oldest", () => {
    const attempt = () => resolveRange("2024-12", "2026-12", NOW);
    expect(attempt).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(attempt).toThrowError(/before 2025-01/);
    expect(() => resolveRange("2025-01", "2025-01", NOW)).not.toThrow();
  });

  it("covers at most 24 months: this one and the 23 before", () => {
    expect(resolveRange("2025-01", "2026-12", NOW).months).toHaveLength(24);
  });
});
