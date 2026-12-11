import { vi } from "vitest";
import type { DatadisSession } from "../session.js";
import type { Contract, HourRecord, MaxPowerRecord, Supply } from "../shapes.js";
import { toContracts, toHourRecords, toMaxPower, toSupplies } from "../parse.js";
import {
  CONSUMPTION_NOVEMBER,
  CONSUMPTION_OCTOBER,
  CONTRACTS,
  MAX_POWER_NOVEMBER,
  OTHER_SUPPLY,
  SUPPLIES,
} from "./payloads.js";

export const ONE_SUPPLY: Supply[] = toSupplies(SUPPLIES);
export const TWO_SUPPLIES: Supply[] = toSupplies({ supplies: [...SUPPLIES.supplies, OTHER_SUPPLY] });

export interface FakeData {
  supplies?: Supply[];
  contracts?: () => Promise<readonly Contract[]>;
  consumption?: Record<string, HourRecord[]>;
  maxPower?: Record<string, MaxPowerRecord[]>;
}

/** A session that answers from the fixtures, month by month, and records what it was asked. */
export function fakeSession(data: FakeData = {}) {
  const consumption = data.consumption ?? {
    "2026-10": toHourRecords(CONSUMPTION_OCTOBER, "2026-10"),
    "2026-11": toHourRecords(CONSUMPTION_NOVEMBER, "2026-11"),
  };
  const maxPower = data.maxPower ?? { "2026-11": toMaxPower(MAX_POWER_NOVEMBER, "2026-11") };
  const supplies = vi.fn(async () => data.supplies ?? ONE_SUPPLY);
  const contracts = vi.fn(data.contracts ?? (async () => toContracts(CONTRACTS)));
  const consumptionFn = vi.fn(async (_supply: Supply, month: string) => consumption[month] ?? []);
  const maxPowerFn = vi.fn(async (_supply: Supply, month: string) => maxPower[month] ?? []);
  const session = {
    supplies,
    contracts,
    consumption: consumptionFn,
    maxPower: maxPowerFn,
    healthcheck: async () => undefined,
    close: async () => undefined,
  } as unknown as DatadisSession;
  return { session, supplies, contracts, consumption: consumptionFn, maxPower: maxPowerFn };
}
