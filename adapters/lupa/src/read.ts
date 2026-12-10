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
 */
export function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[€\s]/g, "");
  if (cleaned === "") return null;
  const normalised = cleaned.includes(",") ? cleaned.replace(/\./g, "").replace(",", ".") : cleaned;
  if (!/^-?\d+(\.\d+)?$/.test(normalised)) return null;
  return Number(normalised);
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
