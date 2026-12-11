import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OTHER_SUPPLY, SUPPLIES } from "../__fixtures__/payloads.js";
import { fakeSession, TWO_SUPPLIES } from "../__fixtures__/session.js";
import { PontixError } from "@pontix/core/adapter";
import { toHourRecords } from "../parse.js";
import { getConsumptionInput, getConsumptionTool } from "./get-consumption.js";
import { getContractInput, getContractTool } from "./get-contract.js";
import { getMaxPowerInput, getMaxPowerTool } from "./get-max-power.js";
import { listSuppliesInput, listSuppliesTool } from "./list-supplies.js";
import type { DatadisSession } from "../session.js";

type Out = Record<string, any>;

const run = async (tool: { execute: (...args: never[]) => Promise<unknown> }, session: DatadisSession, input: unknown): Promise<Out> =>
  (await (tool.execute as (s: DatadisSession, i: unknown, c: unknown) => Promise<unknown>)(session, input, {})) as Out;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T10:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("list_supplies", () => {
  it("lists the supplies with ISO dates and an open end as null", async () => {
    const out = await run(listSuppliesTool, fakeSession().session, listSuppliesInput.parse({}));
    expect(out["supplies"]).toHaveLength(1);
    expect(out["supplies"][0]).toMatchObject({
      cups: "ES0000000000000000AB0F",
      distributor: "UFD DISTRIBUCION ELECTRICIDAD",
      distributorCode: "2",
      pointType: "5",
      validFrom: "2019-05-03",
      validTo: null,
    });
    expect(SUPPLIES.supplies[0]?.validDateTo).toBe("");
  });
});

describe("get_contract", () => {
  it("lists the contracts newest first and marks the one in force", async () => {
    const out = await run(getContractTool, fakeSession().session, getContractInput.parse({}));
    expect(out["contracts"].map((c: Out) => [c["marketer"], c["current"]])).toEqual([
      ["COMERCIALIZADORA ACTUAL SL", true],
      ["COMERCIALIZADORA ANTIGUA SA", false],
    ]);
    expect(out["contracts"][0]).toMatchObject({ contractedPowerKw: [4.6, 4.6], accessFare: "2.0TD", endDate: null });
  });

  it("needs a cups when the account has several, and takes the one named", async () => {
    const fake = fakeSession({ supplies: TWO_SUPPLIES });
    await expect(run(getContractTool, fake.session, getContractInput.parse({}))).rejects.toMatchObject({ code: "invalid_input" });
    const out = await run(getContractTool, fake.session, getContractInput.parse({ cups: OTHER_SUPPLY.cups }));
    expect(out["cups"]).toBe(OTHER_SUPPLY.cups);
    expect(fake.contracts).toHaveBeenCalledWith(expect.objectContaining({ cups: OTHER_SUPPLY.cups, distributorCode: "8" }));
  });
});

describe("get_consumption", () => {
  it("defaults to last month and this one, by day, and reports the month with no data", async () => {
    const fake = fakeSession();
    const out = await run(getConsumptionTool, fake.session, getConsumptionInput.parse({}));

    expect(out).toMatchObject({ from: "2026-11", to: "2026-12", granularity: "day", unit: "kWh" });
    expect(fake.consumption.mock.calls.map(([, month]) => month)).toEqual(["2026-11", "2026-12"]);
    expect(out["monthsWithoutData"]).toEqual(["2026-12"]);
    expect(out["totals"]).toEqual({ kwh: 22.8, hours: 48, realCount: 44, estimatedCount: 4 });
    expect(out["periods"].map((p: Out) => p["period"])).toEqual(["2026-11-01", "2026-11-02"]);
    expect(out["busiestHour"]).toBe(20);
    expect(out["byHourOfDay"]).toHaveLength(24);
  });

  it("groups by month", async () => {
    const out = await run(getConsumptionTool, fakeSession().session, getConsumptionInput.parse({ from: "2026-10", to: "2026-11", granularity: "month" }));
    expect(out["periods"].map((p: Out) => [p["period"], p["kwh"]])).toEqual([["2026-10", 11.4], ["2026-11", 22.8]]);
  });

  it("gives hourly rows for one month and no hour-of-day profile", async () => {
    const out = await run(getConsumptionTool, fakeSession().session, getConsumptionInput.parse({ from: "2026-11", to: "2026-11", granularity: "hour" }));
    expect(out["periods"]).toHaveLength(48);
    expect(out["periods"][0]).toMatchObject({ period: "2026-11-01T00:00" });
    expect(out).not.toHaveProperty("byHourOfDay");
  });

  it("refuses hourly rows over several months before asking Datadis anything", async () => {
    const fake = fakeSession();
    await expect(run(getConsumptionTool, fake.session, getConsumptionInput.parse({ from: "2026-10", to: "2026-11", granularity: "hour" }))).rejects.toThrow(/granularity "day"/);
    expect(fake.supplies).not.toHaveBeenCalled();
    expect(fake.consumption).not.toHaveBeenCalled();
  });

  it("refuses a start more than two years back, and a month in the future, before asking anything", async () => {
    const fake = fakeSession();
    await expect(run(getConsumptionTool, fake.session, getConsumptionInput.parse({ from: "2024-06", to: "2024-07" }))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run(getConsumptionTool, fake.session, getConsumptionInput.parse({ from: "2025-01", to: "2027-02" }))).rejects.toMatchObject({ code: "invalid_input" });
    expect(fake.supplies).not.toHaveBeenCalled();
  });

  it("validates the month format and the granularity", () => {
    expect(() => getConsumptionInput.parse({ from: "2026-13" })).toThrow();
    expect(() => getConsumptionInput.parse({ from: "2026-1" })).toThrow();
    expect(() => getConsumptionInput.parse({ granularity: "minute" })).toThrow();
  });

  it("passes upstream errors through", async () => {
    const fake = fakeSession();
    fake.consumption.mockRejectedValueOnce(new PontixError("rate_limited", "once a day", { adapterId: "datadis" }));
    await expect(run(getConsumptionTool, fake.session, getConsumptionInput.parse({}))).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("counts estimated readings apart from real ones", async () => {
    const records = toHourRecords({ timeCurve: [{ date: "2026/11/01", time: "01:00", consumptionKWh: 1, obtainMethod: "Estimada" }] }, "2026-11");
    const out = await run(
      getConsumptionTool,
      fakeSession({ consumption: { "2026-11": records } }).session,
      getConsumptionInput.parse({ from: "2026-11", to: "2026-11" }),
    );
    expect(out["totals"]).toMatchObject({ realCount: 0, estimatedCount: 1 });
  });
});

describe("get_max_power", () => {
  it("returns the readings, the highest, and the comparison with the contracted power", async () => {
    const out = await run(getMaxPowerTool, fakeSession().session, getMaxPowerInput.parse({ from: "2026-11", to: "2026-11" }));
    expect(out["max"]).toEqual({ date: "2026-11-12", time: "21:15", maxPowerKw: 4.2, period: "PUNTA" });
    expect(out["rows"]).toHaveLength(2);
    expect(out["comparison"]).toMatchObject({
      contractedPowerKw: [4.6, 4.6],
      highestContractedKw: 4.6,
      maxPowerKw: 4.2,
      percentOfHighestContracted: 91.3,
      exceeded: false,
    });
    expect(out["truncated"]).toBe(false);
  });

  it("flags a reading above the contracted power", async () => {
    const out = await run(
      getMaxPowerTool,
      fakeSession({ maxPower: { "2026-11": [{ date: "2026-11-05", time: "20:00", maxPowerKw: 5.1, period: null }] } }).session,
      getMaxPowerInput.parse({ from: "2026-11", to: "2026-11" }),
    );
    expect(out["comparison"]).toMatchObject({ exceeded: true });
  });

  it("still answers, without a comparison, when the contract cannot be read", async () => {
    const out = await run(
      getMaxPowerTool,
      fakeSession({ contracts: async () => { throw new PontixError("upstream_unavailable", "down", { adapterId: "datadis" }); } }).session,
      getMaxPowerInput.parse({ from: "2026-11", to: "2026-11" }),
    );
    expect(out["comparison"]).toBeNull();
    expect(out["max"]).toMatchObject({ maxPowerKw: 4.2 });
  });

  it("answers an empty range with no maximum and says which months had nothing", async () => {
    const out = await run(getMaxPowerTool, fakeSession().session, getMaxPowerInput.parse({ from: "2026-09", to: "2026-10" }));
    expect(out["max"]).toBeNull();
    expect(out["comparison"]).toBeNull();
    expect(out["monthsWithoutData"]).toEqual(["2026-09", "2026-10"]);
  });

  it("keeps the highest rows when there are too many", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ date: `2026-11-${String((i % 28) + 1).padStart(2, "0")}`, time: "10:00", maxPowerKw: 1 + i / 100, period: null }));
    const out = await run(getMaxPowerTool, fakeSession({ maxPower: { "2026-11": rows } }).session, getMaxPowerInput.parse({ from: "2026-11", to: "2026-11" }));
    expect(out["totalRows"]).toBe(300);
    expect(out["truncated"]).toBe(true);
    expect(out["rows"]).toHaveLength(200);
    expect(out["max"]["maxPowerKw"]).toBeCloseTo(3.99, 5);
  });

  it("refuses a range older than two years", async () => {
    await expect(run(getMaxPowerTool, fakeSession().session, getMaxPowerInput.parse({ from: "2023-01", to: "2023-02" }))).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("get_consumption coverage", () => {
  it("reports the holes of a month and leaves the totals alone", async () => {
    const hours = (date: string, count: number) => Array.from({ length: count }, (_, hour) => ({ date, hour, kwh: 0.5, real: true }));
    const records = [...hours("2026-11-12", 24), ...hours("2026-11-16", 1), ...hours("2026-11-17", 24)];
    const out = await run(getConsumptionTool, fakeSession({ consumption: { "2026-11": records } }).session, getConsumptionInput.parse({ from: "2026-11", to: "2026-11" }));

    expect(out["totals"]).toMatchObject({ kwh: 24.5, hours: 49 });
    expect(out["coverage"]).toMatchObject({ firstDay: "2026-11-12", lastDay: "2026-11-17", missingDayCount: 14 });
    expect(out["coverage"]["missingDays"]).toContain("2026-11-13");
    expect(out["coverage"]["missingDays"]).not.toContain("2026-11-18");
    expect(out["coverage"]["incompleteDays"]).toEqual([{ date: "2026-11-16", hours: 1, expectedHours: 24 }]);
  });
});
