import { PontixError, z } from "@pontix/core/adapter";
import { currentMonth, monthFromIndex, monthIndex, monthsBetween } from "./dates.js";
import { ADAPTER_ID } from "./mappers.js";

/**
 * How many months before the current one a query may start. Datadis refuses a
 * start more than two years back, and its cut-off is by day, so a whole month
 * at 24 months back can fall just outside it: 23 is the oldest month that is
 * always inside. It also caps a call at 24 months (this one and the 23 before),
 * which is why there is no separate length check.
 */
export const MAX_MONTHS_BACK = 23;

export const monthInput = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "A month is written YYYY-MM, such as 2026-11");

export interface MonthRange {
  readonly from: string;
  readonly to: string;
  readonly months: readonly string[];
}

function refuse(message: string): never {
  throw new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });
}

/**
 * The months a call covers, or a refusal that says why.
 *
 * Without `to` the range ends this month; without `from` it starts the month
 * before `to`. Everything is checked before any query is sent, because each
 * query is limited to about one a day.
 */
export function resolveRange(from: string | undefined, to: string | undefined, now: Date = new Date()): MonthRange {
  const current = currentMonth(now);
  const end = to ?? current;
  const start = from ?? monthFromIndex(monthIndex(end) - 1);

  if (monthIndex(start) > monthIndex(end)) refuse(`"from" (${start}) is after "to" (${end}).`);
  if (monthIndex(end) > monthIndex(current)) refuse(`"to" (${end}) is in the future; the current month is ${current}.`);
  const oldest = monthFromIndex(monthIndex(current) - MAX_MONTHS_BACK);
  if (monthIndex(start) < monthIndex(oldest)) {
    refuse(`Datadis only serves about the last two years, so "from" cannot be before ${oldest} (it was ${start}).`);
  }
  return { from: start, to: end, months: monthsBetween(start, end) };
}
