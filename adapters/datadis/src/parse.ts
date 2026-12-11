import { applyMapper } from "@pontix/core/adapter";
import { toIsoDate } from "./dates.js";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import {
  rawConsumption,
  rawContractList,
  rawMaxPower,
  supplyList,
  type Contract,
  type HourRecord,
  type MaxPowerRecord,
  type Supply,
} from "./shapes.js";

/**
 * The spellings of the contracted power list. An array of numbers, which a
 * mapper cannot read, so the one place a field name is in code rather than in
 * `mappers.json`. Datadis spells it `contractedPowerkW`.
 */
const POWER_KEYS = ["contractedPowerkW", "contractedPowerKW", "contractedPowerKw"] as const;

export function toSupplies(payload: unknown): Supply[] {
  return supplyList.parse(applyMapper(MAPPERS, "supplyList", payload, ADAPTER_ID)).supplies.map((entry) => ({
    ...entry,
    validFrom: toIsoDate(entry.validFrom),
    validTo: toIsoDate(entry.validTo),
  }));
}

/** The raw rows of an envelope, found where the mapper says they are. */
function rawRows(payload: unknown, mapperName: string): readonly unknown[] {
  if (Array.isArray(payload)) return payload;
  const mapper = MAPPERS[mapperName];
  if (mapper?.kind === "page" && typeof payload === "object" && payload !== null) {
    for (const key of mapper.rows.from) {
      const rows = (payload as Record<string, unknown>)[key];
      if (Array.isArray(rows)) return rows;
    }
  }
  return [];
}

function readPowers(row: unknown): number[] {
  if (typeof row !== "object" || row === null) return [];
  const record = row as Record<string, unknown>;
  for (const key of POWER_KEYS) {
    const value = record[key];
    const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    const numbers = list
      .map((item) => (typeof item === "number" ? item : Number(String(item).trim().replace(",", "."))))
      .filter((item) => Number.isFinite(item));
    if (numbers.length > 0) return numbers;
  }
  return [];
}

export function toContracts(payload: unknown): Contract[] {
  const mapped = rawContractList.parse(applyMapper(MAPPERS, "contractList", payload, ADAPTER_ID)).contracts;
  const raw = rawRows(payload, "contractList");
  return mapped.map((entry, index) => ({
    ...entry,
    startDate: toIsoDate(entry.startDate),
    endDate: toIsoDate(entry.endDate),
    contractedPowerKw: readPowers(raw[index]),
  }));
}

/**
 * Datadis's hourly curve as one record per hour that STARTS at that point.
 *
 * A row's `time` names the hour that ENDS: `01:00` is the hour from 00:00 to
 * 01:00 and `24:00` the last of the day. So the start is the label minus one.
 *
 * A `00:00` row is a distributor glitch on a day that already has its `24:00`
 * and is dropped; on a day that lacks one it is that missing last hour.
 *
 * Daylight saving days are kept whole. A 23-hour day simply has 23 rows. A
 * 25-hour day has a 25th label (`25:00`, kept as hour 24) or a label that
 * comes twice with different readings: the second is kept, marked `repeated`.
 * A row repeated exactly (same label, reading and method) is a duplicate and
 * is dropped, so a total never counts an hour twice.
 *
 * Rows dated outside the month asked for are dropped (a `00:00` of the next
 * day is the usual one).
 */
export function toHourRecords(payload: unknown, month: string): HourRecord[] {
  const { rows } = rawConsumption.parse(applyMapper(MAPPERS, "consumptionList", payload, ADAPTER_ID));
  const seen = new Map<string, HourRecord[]>();
  const midnights: HourRecord[] = [];

  for (const row of rows) {
    const date = toIsoDate(row.date);
    const match = /^(\d{1,2}):(\d{2})$/.exec(row.time.trim());
    if (date === null || !date.startsWith(month) || match === null || row.kwh === null) continue;
    const label = Number(match[1]);
    if (label > 25) continue;
    const real = (row.method ?? "").trim().toLowerCase() === "real";
    if (label === 0) {
      midnights.push({ date, hour: 23, kwh: row.kwh, real });
      continue;
    }
    const key = `${date}|${label - 1}`;
    const existing = seen.get(key) ?? [];
    if (existing.some((record) => record.kwh === row.kwh && record.real === real)) continue;
    seen.set(key, [...existing, { date, hour: label - 1, kwh: row.kwh, real, ...(existing.length > 0 ? { repeated: true } : {}) }]);
  }
  for (const record of midnights) {
    const key = `${record.date}|${record.hour}`;
    if (!seen.has(key)) seen.set(key, [record]);
  }

  return [...seen.values()]
    .flat()
    .sort((a, b) => (a.date === b.date ? a.hour - b.hour : a.date < b.date ? -1 : 1));
}

export function toMaxPower(payload: unknown, month: string): MaxPowerRecord[] {
  const { rows } = rawMaxPower.parse(applyMapper(MAPPERS, "maxPowerList", payload, ADAPTER_ID));
  const records: MaxPowerRecord[] = [];
  for (const row of rows) {
    const date = toIsoDate(row.date);
    if (date === null || !date.startsWith(month) || row.maxPowerKw === null) continue;
    records.push({ date, time: row.time, maxPowerKw: row.maxPowerKw, period: row.period });
  }
  return records.sort((a, b) => (a.date === b.date ? (a.time ?? "").localeCompare(b.time ?? "") : a.date < b.date ? -1 : 1));
}
