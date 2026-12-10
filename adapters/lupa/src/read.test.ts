import { describe, expect, it } from "vitest";
import { isoDay, num } from "./read.js";

describe("num", () => {
  it.each([
    [12, 12],
    ["12", 12],
    ["12.5", 12.5],
    ["12,5", 12.5],
    ["1.234,56", 1234.56],
    ["12,77€", 12.77],
    ["-0,50", -0.5],
  ])("reads %j as %f", (value, expected) => {
    expect(num(value)).toBe(expected);
  });

  it("reads a dot and no comma as a decimal point by default, so a coordinate is never inflated", () => {
    expect(num("43.463")).toBe(43.463);
    expect(num("-3.811640 ")).toBe(-3.81164);
    expect(num("1.234")).toBe(1.234);
  });

  it("reads a dot that groups exactly three figures as thousands for an amount of money (grouped)", () => {
    expect(num("1.234", true)).toBe(1234);
    expect(num("1.234.567", true)).toBe(1234567);
    expect(num("-1.234", true)).toBe(-1234);
    // Anything that is not that shape stays a decimal point.
    expect(num("12.5", true)).toBe(12.5);
    expect(num("1.2345", true)).toBe(1.2345);
    expect(num("0.500", true)).toBe(0.5);
  });

  it.each([null, undefined, "", " ", "abc", "1,2,3", Number.NaN, {}])("reads %j as nothing", (value) => {
    expect(num(value)).toBeNull();
  });
});

describe("isoDay", () => {
  it("accepts YYYY-MM-DD, with or without a time, and normalises dd/mm/yyyy", () => {
    expect(isoDay("2026-12-09", "x")).toBe("2026-12-09");
    expect(isoDay("2026-12-09T10:00:00", "x")).toBe("2026-12-09");
    expect(isoDay("2026-12-09 10:00", "x")).toBe("2026-12-09");
    expect(isoDay("2026-12-09T10:00:00.000Z", "x")).toBe("2026-12-09");
    expect(isoDay("09/12/2026", "x")).toBe("2026-12-09");
    expect(isoDay("29/02/2028", "x")).toBe("2028-02-29");
  });

  it("reads nothing as null", () => {
    expect(isoDay(undefined, "x")).toBeNull();
    expect(isoDay(null, "x")).toBeNull();
    expect(isoDay("  ", "x")).toBeNull();
  });

  it.each(["yesterday", "2026-13-01", "2026-02-30", "31/04/2026", "9/12/2026", "2026/12/09", "12-09-2026", "2026-12-09junk"])(
    "refuses %j as a changed shape",
    (value) => {
      expect(() => isoDay(value, "ticket list")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    },
  );
});
