import { PontixError } from "@pontix/core/adapter";
import { fold } from "./parse.js";
import { ADAPTER_ID } from "./mappers.js";
import type { Province, Station } from "./shapes.js";

/**
 * Spanish names for the provinces the Ministry lists only in another official
 * language, or in another word order, so "Vizcaya" finds BIZKAIA.
 */
const PROVINCE_ALIASES: Readonly<Record<string, string>> = {
  vizcaya: "bizkaia",
  guipuzcoa: "gipuzkoa",
  orense: "ourense",
  gerona: "girona",
  lerida: "lleida",
  "la coruna": "coruna",
  "a coruna": "coruna",
  baleares: "balears",
  "islas baleares": "balears",
  "illes balears": "balears",
};

/** How many candidate names a refusal lists before it says how many more there are. */
const MAX_LISTED = 12;

function listed(names: readonly string[]): string {
  const shown = names.slice(0, MAX_LISTED).join(", ");
  return names.length > MAX_LISTED ? `${shown} and ${names.length - MAX_LISTED} more` : shown;
}

/**
 * The ids of the provinces a name refers to. The Ministry writes some of them
 * with a second name (`ARABA/ÁLAVA`, `BALEARS (ILLES)`), so a name matches the
 * whole, or either side of a slash, ignoring case and accents. A number is an id.
 * Part of a name is accepted only when it points at one province: a fragment
 * that fits several is refused with the candidates, rather than searching them all.
 */
export function resolveProvinces(provinces: readonly Province[], query: string): string[] {
  const wanted = PROVINCE_ALIASES[fold(query)] ?? fold(query);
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
  if (exact.length > 0) return exact.map((province) => province.id);
  const found = provinces.filter((province) => matches(province, true));
  if (found.length > 1) {
    throw new PontixError("invalid_input", `"${query}" fits several provinces: ${listed(found.map((province) => province.name))}. Give the full name.`, {
      adapterId: ADAPTER_ID,
    });
  }
  if (found.length === 0) {
    throw new PontixError("invalid_input", `No Spanish province matches "${query}". Provinces: ${provinces.map((province) => province.name).join(", ")}.`, {
      adapterId: ADAPTER_ID,
    });
  }
  return found.map((province) => province.id);
}

/**
 * Stations in a municipality: an exact name when there is one, else the one
 * municipality whose name contains the text. A fragment that fits several
 * municipalities is refused with the candidates, rather than mixing them.
 */
export function inMunicipality<T extends Station>(stations: readonly T[], query: string): T[] {
  const wanted = fold(query);
  const named = (station: T) => fold(station.municipality ?? "");
  const exact = stations.filter((station) => named(station) === wanted);
  if (exact.length > 0) return exact;
  const partial = stations.filter((station) => named(station).includes(wanted));
  // One municipality may be written with different case or accents on different
  // stations: count it once, by the same folded name the match uses.
  const byFolded = new Map<string, string>();
  for (const station of partial) {
    if (!byFolded.has(named(station))) byFolded.set(named(station), station.municipality ?? "");
  }
  const names = [...byFolded.values()].sort((a, b) => a.localeCompare(b, "es"));
  if (names.length > 1) {
    throw new PontixError("invalid_input", `"${query}" fits several municipalities: ${listed(names)}. Give the full name, or add the province.`, {
      adapterId: ADAPTER_ID,
    });
  }
  return partial;
}
