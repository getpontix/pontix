import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/**
 * Dates as Datadis writes them (`YYYY/MM/dd`, queries take `YYYY/MM`) and as
 * this connector speaks them (ISO `YYYY-MM-DD`, months as `YYYY-MM`).
 */

/** `2026/11/03` (or already `2026-11-03`) as `2026-11-03`; null when it is neither. */
export function toIsoDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const match = /^(\d{4})[/-](\d{2})[/-](\d{2})$/.exec(value.trim());
  return match === null ? null : `${match[1]}-${match[2]}-${match[3]}`;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The month Datadis expects in a query: `2026-11` becomes `2026/11`. Anything but `YYYY-MM` is refused. */
export function toQueryMonth(month: string): string {
  if (!MONTH.test(month)) {
    throw new PontixError("invalid_input", `A month is written YYYY-MM, such as 2026-11 (got "${month}").`, { adapterId: ADAPTER_ID });
  }
  return month.replace("-", "/");
}

/** `2026-11` as a count of months, so ranges are plain subtraction. */
export function monthIndex(month: string): number {
  const [year, number] = month.split("-");
  return Number(year) * 12 + (Number(number) - 1);
}

export function monthFromIndex(index: number): string {
  const year = Math.floor(index / 12);
  const number = (index % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(number).padStart(2, "0")}`;
}

/** The current month in Spain, where the meters are, whatever the server's own zone. */
export function currentMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

/** Every month from `from` to `to`, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  for (let index = monthIndex(from); index <= monthIndex(to); index += 1) months.push(monthFromIndex(index));
  return months;
}

/** Today's date in Spain as `YYYY-MM-DD`. */
export function currentDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
