import type { HourRecord } from "./shapes.js";

const TIMEZONE = "Europe/Madrid";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Missing days are listed up to this many; the count is always exact. */
export const MISSING_DAYS_CAP = 31;

export interface Coverage {
  /** First and last day with at least one reading; null when there is no data at all. */
  readonly firstDay: string | null;
  readonly lastDay: string | null;
  /** Days between the start of the range and `lastDay` with no reading at all (capped; see `missingDayCount`). */
  readonly missingDays: readonly string[];
  readonly missingDayCount: number;
  /** Days with some readings but fewer than the hours that day has. */
  readonly incompleteDays: readonly { readonly date: string; readonly hours: number; readonly expectedHours: number }[];
  /** What the fields mean, so the answer explains itself. */
  readonly note: string;
}

const NOTE =
  "Days after lastDay are not published yet (Datadis lags about two days), not missing. " +
  "missingDays and incompleteDays are real holes in the data: mention them before comparing totals.";

const zoneParts = new Intl.DateTimeFormat("en-US", {
  timeZone: TIMEZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** Minutes the local clock in Spain is ahead of UTC at this instant. */
function offsetMinutes(at: number): number {
  const part = (type: string) => Number(zoneParts.formatToParts(new Date(at)).find((p) => p.type === type)?.value);
  const local = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return Math.round((local - Math.floor(at / 1000) * 1000) / 60_000);
}

/** The instant of local midnight at the start of `day` (UTC midnight of the date, shifted by the offset in force before it). */
function localMidnight(day: number): number {
  return day - offsetMinutes(day - DAY_MS / 2) * 60_000;
}

function utcDay(iso: string): number {
  const [year, month, date] = iso.split("-").map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1);
}

function isoOf(day: number): string {
  return new Date(day).toISOString().slice(0, 10);
}

/** Hours the day has on the meter's clock: 24, or 23 and 25 on the two clock-change days. */
export function expectedHours(iso: string): number {
  const day = utcDay(iso);
  return Math.round((localMidnight(day + DAY_MS) - localMidnight(day)) / HOUR_MS);
}

/**
 * Where the data has holes. The range starts at `rangeStart` (an ISO date) and
 * is judged only up to the last day that has data: later days are unpublished.
 */
export function describeCoverage(records: readonly HourRecord[], rangeStart: string): Coverage {
  const perDay = new Map<string, number>();
  for (const record of records) perDay.set(record.date, (perDay.get(record.date) ?? 0) + 1);
  const days = [...perDay.keys()].sort();
  const firstDay = days[0] ?? null;
  const lastDay = days[days.length - 1] ?? null;
  if (lastDay === null) {
    return { firstDay, lastDay, missingDays: [], missingDayCount: 0, incompleteDays: [], note: NOTE };
  }

  const missing: string[] = [];
  let missingDayCount = 0;
  for (let day = utcDay(rangeStart); day <= utcDay(lastDay); day += DAY_MS) {
    const iso = isoOf(day);
    if (perDay.has(iso)) continue;
    missingDayCount += 1;
    if (missing.length < MISSING_DAYS_CAP) missing.push(iso);
  }

  const incompleteDays = days.flatMap((date) => {
    const hours = perDay.get(date) ?? 0;
    const expected = expectedHours(date);
    return hours < expected ? [{ date, hours, expectedHours: expected }] : [];
  });

  return { firstDay, lastDay, missingDays: missing, missingDayCount, incompleteDays, note: NOTE };
}
