import { PontixError } from "@pontix/core/adapter";
import { fold } from "./parse.js";
import { ADAPTER_ID } from "./mappers.js";
import type { Province, Station } from "./shapes.js";

/**
 * The ids of the provinces a name refers to. The Ministry writes some of them
 * with a second name (`ARABA/ÁLAVA`, `BALEARS (ILLES)`), so a name matches the
 * whole, or either side of a slash, ignoring case and accents. A number is an id.
 */
export function resolveProvinces(provinces: readonly Province[], query: string): string[] {
  const wanted = fold(query);
  const digits = query.trim();
  const id = /^\d{1,2}$/.test(digits) ? digits.padStart(2, "0") : undefined;
  const byId = provinces.filter((province) => province.id === id);
  if (byId.length > 0) return byId.map((province) => province.id);

  const matches = (province: Province, partial: boolean) =>
    [province.name, ...province.name.split("/")].some((name) => {
      const folded = fold(name);
      return partial ? folded.includes(wanted) : folded === wanted;
    });
  const exact = provinces.filter((province) => matches(province, false));
  const found = exact.length > 0 ? exact : provinces.filter((province) => matches(province, true));
  if (found.length === 0) {
    throw new PontixError("invalid_input", `No Spanish province matches "${query}". Provinces: ${provinces.map((province) => province.name).join(", ")}.`, {
      adapterId: ADAPTER_ID,
    });
  }
  return found.map((province) => province.id);
}

/** Stations in a municipality: an exact name when there is one, else any name that contains the text. */
export function inMunicipality<T extends Station>(stations: readonly T[], query: string): T[] {
  const wanted = fold(query);
  const named = (station: T) => fold(station.municipality ?? "");
  const exact = stations.filter((station) => named(station) === wanted);
  return exact.length > 0 ? exact : stations.filter((station) => named(station).includes(wanted));
}
