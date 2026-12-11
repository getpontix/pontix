import type { HourRecord } from "./shapes.js";

export type Granularity = "month" | "day" | "hour";

/** Three decimals is a watt-hour, which is as fine as a meter reads. */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface Bucket {
  /** `2026-11`, `2026-11-03` or `2026-11-03T05:00`, by granularity (local time; `#2` marks a repeated hour). */
  readonly period: string;
  readonly kwh: number;
  readonly realCount: number;
  readonly estimatedCount: number;
}

export interface Summary {
  readonly totals: { readonly kwh: number; readonly hours: number; readonly realCount: number; readonly estimatedCount: number };
  readonly periods: readonly Bucket[];
  /** The average over the days in range of what was used in each hour that starts at `hour`. */
  readonly byHourOfDay: readonly { readonly hour: number; readonly avgKwh: number | null }[];
  /** The hour of the day with the highest average; null without data. */
  readonly busiestHour: number | null;
}

function keyOf(record: HourRecord, granularity: Granularity): string {
  if (granularity === "month") return record.date.slice(0, 7);
  if (granularity === "day") return record.date;
  // A repeated hour (the autumn clock change) keeps its own row, marked `#2`, rather than merging into the first.
  return `${record.date}T${String(record.hour).padStart(2, "0")}:00${record.repeated === true ? "#2" : ""}`;
}

/** Sums hourly records into the periods asked for, without ever rounding a sum before it is complete. */
export function summarise(records: readonly HourRecord[], granularity: Granularity): Summary {
  const buckets = new Map<string, { kwh: number; real: number; estimated: number }>();
  const perHour = Array.from({ length: 24 }, () => ({ kwh: 0, n: 0 }));
  let total = 0;
  let real = 0;
  let estimated = 0;

  for (const record of records) {
    const key = keyOf(record, granularity);
    const bucket = buckets.get(key) ?? { kwh: 0, real: 0, estimated: 0 };
    bucket.kwh += record.kwh;
    if (record.real) bucket.real += 1;
    else bucket.estimated += 1;
    buckets.set(key, bucket);

    total += record.kwh;
    if (record.real) real += 1;
    else estimated += 1;
    const slot = perHour[record.hour];
    if (slot !== undefined) {
      slot.kwh += record.kwh;
      slot.n += 1;
    }
  }

  const byHourOfDay = perHour.map((slot, hour) => ({ hour, avgKwh: slot.n === 0 ? null : round3(slot.kwh / slot.n) }));
  let busiestHour: number | null = null;
  let best = -Infinity;
  for (const entry of byHourOfDay) {
    if (entry.avgKwh !== null && entry.avgKwh > best) {
      best = entry.avgKwh;
      busiestHour = entry.hour;
    }
  }

  return {
    totals: { kwh: round3(total), hours: real + estimated, realCount: real, estimatedCount: estimated },
    periods: [...buckets.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([period, bucket]) => ({ period, kwh: round3(bucket.kwh), realCount: bucket.real, estimatedCount: bucket.estimated })),
    byHourOfDay,
    busiestHour,
  };
}
