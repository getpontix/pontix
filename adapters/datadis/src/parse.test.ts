import { describe, expect, it } from "vitest";
import {
  CONSUMPTION_NOVEMBER,
  CONTRACTS,
  DAY_KWH,
  MAX_POWER_NOVEMBER,
  SUPPLIES,
  day,
  glitch,
} from "./__fixtures__/payloads.js";
import { monthsBetween, toIsoDate } from "./dates.js";
import { toContracts, toHourRecords, toMaxPower, toSupplies } from "./parse.js";

describe("supplies", () => {
  it("reads a supply, with ISO dates and an open end as null", () => {
    expect(toSupplies(SUPPLIES)).toEqual([
      {
        cups: "ES0000000000000000AB0F",
        address: "CALLE EJEMPLO 1 2 A",
        postalCode: "28001",
        municipality: "MADRID",
        province: "Madrid",
        distributor: "UFD DISTRIBUCION ELECTRICIDAD",
        distributorCode: "2",
        pointType: "5",
        validFrom: "2019-05-03",
        validTo: null,
      },
    ]);
  });

  it("reads an empty list as no supplies and a missing key as upstream_changed", () => {
    expect(toSupplies({ supplies: [] })).toEqual([]);
    expect(toSupplies([])).toEqual([]);
    expect(() => toSupplies({ surprise: [] })).toThrowError(/did not match the expected shape/);
  });

  it("calls a supply without its distributor code upstream_changed", () => {
    expect(() => toSupplies({ supplies: [{ cups: "ES1", pointType: 5 }] })).toThrowError(/did not match/);
  });
});

describe("contracts", () => {
  it("reads every contract with its contracted power per period", () => {
    const [closed, current] = toContracts(CONTRACTS);
    expect(closed).toMatchObject({ startDate: "2019-05-03", endDate: "2024-02-29", contractedPowerKw: [3.45, 3.45] });
    expect(current).toEqual({
      startDate: "2024-03-01",
      endDate: null,
      marketer: "COMERCIALIZADORA ACTUAL SL",
      accessFare: "2.0TD",
      tariffCode: "2.0TD",
      timeDiscrimination: null,
      tension: "B",
      contractedPowerKw: [4.6, 4.6],
    });
  });

  it("reads powers written as strings with a decimal comma, and leaves none when absent", () => {
    const [one] = toContracts({ contract: [{ contractedPowerkW: ["5,75", "5.75"] }] });
    expect(one?.contractedPowerKw).toEqual([5.75, 5.75]);
    const [none] = toContracts({ contract: [{ marketer: "X" }] });
    expect(none?.contractedPowerKw).toEqual([]);
  });
});

describe("hourly consumption", () => {
  it("labels each hour by the hour that starts: 01:00 is hour 0 and 24:00 is hour 23", () => {
    const records = toHourRecords({ timeCurve: day("2026/11/01") }, "2026-11");
    expect(records).toHaveLength(24);
    expect(records[0]).toEqual({ date: "2026-11-01", hour: 0, kwh: 0.25, real: true });
    expect(records[23]).toMatchObject({ date: "2026-11-01", hour: 23, kwh: 0.25 });
    expect(records.reduce((sum, record) => sum + record.kwh, 0)).toBeCloseTo(DAY_KWH, 6);
  });

  it("drops the spurious 00:00 row on a day that already has its 24:00", () => {
    const records = toHourRecords(CONSUMPTION_NOVEMBER, "2026-11");
    expect(records.filter((record) => record.date === "2026-11-01")).toHaveLength(24);
    expect(records.some((record) => record.kwh === 9.999)).toBe(false);
  });

  it("reads a 00:00 row as the last hour of a day that lacks its 24:00", () => {
    const rows = [...day("2026/11/03").slice(0, 23), glitch("2026/11/03")];
    const records = toHourRecords({ timeCurve: rows }, "2026-11");
    expect(records).toHaveLength(24);
    expect(records[23]).toMatchObject({ hour: 23, kwh: 9.999 });
  });

  it("keeps a 23-hour day whole: 23 rows, nothing invented", () => {
    const rows = day("2026/03/29").filter((row) => row.time !== "03:00");
    const records = toHourRecords({ timeCurve: rows }, "2026-03");
    expect(records).toHaveLength(23);
    expect(records.some((record) => record.hour === 2)).toBe(false);
  });

  it("keeps a 25-hour day whole, whether the extra hour is labelled 25:00 or repeats 03:00", () => {
    const extra = { date: "2026/10/25", time: "25:00", consumptionKWh: 0.7, obtainMethod: "Real" };
    const labelled = toHourRecords({ timeCurve: [...day("2026/10/25"), extra, glitch("2026/10/25")] }, "2026-10");
    expect(labelled).toHaveLength(25);
    expect(labelled[24]).toMatchObject({ hour: 24, kwh: 0.7 });
    expect(labelled.some((record) => record.kwh === 9.999)).toBe(false);

    const again = { date: "2026/10/25", time: "03:00", consumptionKWh: 0.6, obtainMethod: "Real" };
    const repeated = toHourRecords({ timeCurve: [...day("2026/10/25"), again] }, "2026-10");
    expect(repeated).toHaveLength(25);
    expect(repeated.filter((record) => record.hour === 2).map((record) => [record.kwh, record.repeated])).toEqual([
      [0.25, undefined],
      [0.6, true],
    ]);
    expect(repeated.reduce((sum, record) => sum + record.kwh, 0)).toBeCloseTo(DAY_KWH + 0.6, 6);
  });

  it("drops a row that is an exact duplicate of another", () => {
    const rows = [...day("2026/11/01"), ...day("2026/11/01").slice(0, 3)];
    expect(toHourRecords({ timeCurve: rows }, "2026-11")).toHaveLength(24);
  });

  it("marks only the rows Datadis calls Real as real", () => {
    const records = toHourRecords(CONSUMPTION_NOVEMBER, "2026-11").filter((record) => record.date === "2026-11-02");
    expect(records.filter((record) => record.real)).toHaveLength(20);
    expect(records.filter((record) => !record.real).map((record) => record.hour)).toEqual([20, 21, 22, 23]);
  });

  it("keeps one row per hour and leaves out rows of another month", () => {
    const rows = [...day("2026/11/01"), ...day("2026/11/01"), { date: "2026/12/01", time: "00:00", consumptionKWh: 3, obtainMethod: "Real" }];
    expect(toHourRecords({ timeCurve: rows }, "2026-11")).toHaveLength(24);
  });

  it("skips rows it cannot place, and reads an empty month as no rows", () => {
    const rows = [
      { date: "2026/11/01", time: "xx", consumptionKWh: 1, obtainMethod: "Real" },
      { date: "2026/11/01", time: "26:00", consumptionKWh: 1, obtainMethod: "Real" },
      { date: "2026/11/01", time: "05:00", obtainMethod: "Real" },
    ];
    expect(toHourRecords({ timeCurve: rows }, "2026-11")).toEqual([]);
    expect(toHourRecords({ timeCurve: [] }, "2026-11")).toEqual([]);
    expect(toHourRecords([], "2026-11")).toEqual([]);
  });

  it("calls an unknown envelope upstream_changed", () => {
    expect(() => toHourRecords({ error: "x" }, "2026-11")).toThrowError(/did not match/);
  });
});

describe("maximum power", () => {
  it("reads the rows in date order, with ISO dates", () => {
    expect(toMaxPower(MAX_POWER_NOVEMBER, "2026-11")).toEqual([
      { date: "2026-11-03", time: "08:30", maxPowerKw: 2.9, period: "VALLE" },
      { date: "2026-11-12", time: "21:15", maxPowerKw: 4.2, period: "PUNTA" },
    ]);
  });
});

describe("dates", () => {
  it("converts Datadis's slashes and refuses what is not a date", () => {
    expect(toIsoDate("2026/01/09")).toBe("2026-01-09");
    expect(toIsoDate("")).toBeNull();
    expect(toIsoDate("soon")).toBeNull();
    expect(toIsoDate(null)).toBeNull();
  });

  it("lists the months of a range across a year end", () => {
    expect(monthsBetween("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });
});
