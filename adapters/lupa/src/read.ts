import { UpstreamChangedError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";

/**
 * Small, tolerant readers for a private API's JSON. A field that is not what
 * was expected reads as `null`; a payload that is not the shape at all is an
 * `upstream_changed`, so a change shows up where it happens.
 */

export type Row = Readonly<Record<string, unknown>>;

export function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function drift(what: string): UpstreamChangedError {
  return new UpstreamChangedError(`Club Lupa's ${what} no longer has the shape this connector reads`, {
    adapterId: ADAPTER_ID,
  });
}

/** A non-empty string, trimmed, or null. */
export function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * A number from `12`, `"12.5"` or `"1.234,56"`: the Spanish format puts a comma
 * on the decimals and a dot on the thousands, and the API mixes both.
 *
 * A string with a dot and no comma is a decimal point by default (`"43.463305"`,
 * a coordinate; `"12.5"`), because reading `"43.463"` as 43463 would be a silent
 * error. Pass `grouped` for an amount of money, where a dot that groups exactly
 * three figures (`"1.234"`, `"1.234.567"`) is a Spanish thousands separator: a
 * price is never written with three decimals, so that is the safe reading there.
 */
export function num(value: unknown, grouped = false): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[€\s]/g, "");
  if (cleaned === "") return null;
  let normalised = cleaned;
  if (cleaned.includes(",")) normalised = cleaned.replace(/\./g, "").replace(",", ".");
  else if (grouped && /^-?[1-9]\d{0,2}(\.\d{3})+$/.test(cleaned)) normalised = cleaned.replace(/\./g, "");
  if (!/^-?\d+(\.\d+)?$/.test(normalised)) return null;
  return Number(normalised);
}

/**
 * A calendar day as `YYYY-MM-DD`, from `2026-12-09`, `2026-12-09T10:00:00` or
 * `09/12/2026`. Nothing at all reads as null; anything else, or a day that does
 * not exist, is a changed shape.
 */
export function isoDay(value: unknown, what: string): string | null {
  const raw = text(value);
  if (raw === null) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(raw);
  const spanish = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  const [y, m, d] = iso !== null ? [iso[1], iso[2], iso[3]] : spanish !== null ? [spanish[3], spanish[2], spanish[1]] : [];
  if (y === undefined || m === undefined || d === undefined) throw drift(what);
  const at = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (at.getUTCFullYear() !== Number(y) || at.getUTCMonth() !== Number(m) - 1 || at.getUTCDate() !== Number(d)) throw drift(what);
  return `${y}-${m}-${d}`;
}

/** A record's field, or undefined when the value is not a record. */
export function field(value: unknown, key: string): unknown {
  return isRow(value) ? value[key] : undefined;
}

/** The strings of a list (a lone string counts as a list of one), empty ones dropped; anything else reads as empty. */
export function strings(value: unknown): string[] {
  if (typeof value === "string") return strings([value]);
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const read = text(item);
    return read === null ? [] : [read];
  });
}

/** `data` must be a list (none at all reads as an empty one); each row must be an object. A row that is not one is drift. */
export function rows(data: unknown, what: string): Row[] {
  if (data === null || data === undefined) return [];
  if (!Array.isArray(data)) throw drift(what);
  return data.map((row) => {
    if (!isRow(row)) throw drift(what);
    return row;
  });
}
