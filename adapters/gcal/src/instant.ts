/**
 * The date and time formats the tools accept, and the check that a day exists.
 *
 * Here and not under `tools/` because `tools.test.ts` reads that directory as
 * the list of tools, so a helper placed there would read as a tool nobody
 * registered.
 */

/**
 * An RFC 3339 instant: date, time and an offset, seconds optional.
 *
 * Google insists on the offset, and the alternative to insisting on it here is
 * guessing the operator's zone — the same mistake whichever way it errs. Seconds
 * are optional on input because a model writes `09:00`; they are restored when
 * the instant is sent.
 */
export const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** A calendar date, `yyyy-mm-dd`, which is how Google spells an all-day event. */
export const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether year, month and day name a day that exists. */
function dayExists(year: string | undefined, month: string | undefined, day: string | undefined): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCDate() === Number(day) && date.getUTCMonth() === Number(month) - 1;
}

/**
 * Whether the date part names a day that exists.
 *
 * `Date.parse` is not enough: it reads `2026-02-30` as the 2nd of March, so a
 * window would silently be somebody else's rather than refused.
 */
export function isRealInstant(value: string): boolean {
  const match = INSTANT.exec(value);
  if (match === null) return false;
  const [, year, month, day] = match;
  return dayExists(year, month, day) && Number.isFinite(Date.parse(value));
}

/** The same check for a bare date, where `Date.parse` would roll over just the same. */
export function isRealDate(value: string): boolean {
  const match = DATE.exec(value);
  if (match === null) return false;
  const [, year, month, day] = match;
  return dayExists(year, month, day);
}
