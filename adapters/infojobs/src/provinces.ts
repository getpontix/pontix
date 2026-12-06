import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/**
 * InfoJobs' province ids, as `provinceIds` takes them.
 *
 * Source data, not a runtime lookup: the site's own dictionary endpoint
 * (`web.gw.infojobs.net/2/dictionary/province`) answers 500 without a CSRF
 * session cookie, and this connector sends no cookies. The pairs are the
 * `aggregation.province` `{ value, label }` of anonymous searches of
 * `GET /webapp/offers/search` with four broad keywords (none, "administrativo",
 * "comercial", "camarero"), recorded on 2026-12-06. Ids 2 to 53 are Spain's 52
 * provinces and autonomous cities; id 1 is "Otro País" and the rest are foreign
 * regions, none of which is offered. Confirmed to filter live: Madrid (33),
 * Cantabria (13), A Coruña (28) and Las Palmas (20) each returned a result total
 * equal to that province's aggregation count, with only places of that province
 * in the first page. If InfoJobs renumbers them, correct this file.
 *
 * `names` are the spellings accepted besides the case- and accent-insensitive
 * label itself: each half of a bilingual label, and the older Spanish forms.
 */
export interface Province {
  readonly id: number;
  /** The label InfoJobs shows. */
  readonly label: string;
  readonly names: readonly string[];
}

export const PROVINCES: readonly Province[] = [
  { id: 2, label: "Álava/Araba", names: ["Álava", "Araba"] },
  { id: 3, label: "Albacete", names: [] },
  { id: 4, label: "Alicante/Alacant", names: ["Alicante", "Alacant"] },
  { id: 5, label: "Almería", names: [] },
  { id: 6, label: "Asturias", names: ["Principado de Asturias", "Oviedo"] },
  { id: 7, label: "Ávila", names: [] },
  { id: 8, label: "Badajoz", names: [] },
  { id: 9, label: "Barcelona", names: [] },
  { id: 10, label: "Burgos", names: [] },
  { id: 11, label: "Cáceres", names: [] },
  { id: 12, label: "Cádiz", names: [] },
  { id: 13, label: "Cantabria", names: [] },
  { id: 14, label: "Castellón/Castelló", names: ["Castellón", "Castelló"] },
  { id: 15, label: "Ceuta", names: [] },
  { id: 16, label: "Ciudad Real", names: [] },
  { id: 17, label: "Córdoba", names: [] },
  { id: 18, label: "Cuenca", names: [] },
  { id: 19, label: "Girona", names: ["Gerona"] },
  { id: 20, label: "Las Palmas", names: ["Las Palmas de Gran Canaria", "Gran Canaria"] },
  { id: 21, label: "Granada", names: [] },
  { id: 22, label: "Guadalajara", names: [] },
  { id: 23, label: "Guipúzcoa/Gipuzkoa", names: ["Guipúzcoa", "Gipuzkoa"] },
  { id: 24, label: "Huelva", names: [] },
  { id: 25, label: "Huesca", names: [] },
  { id: 26, label: "Islas Baleares/Illes Balears", names: ["Baleares", "Islas Baleares", "Illes Balears", "Mallorca"] },
  { id: 27, label: "Jaén", names: [] },
  { id: 28, label: "A Coruña", names: ["Coruña", "La Coruña"] },
  { id: 29, label: "La Rioja", names: ["Rioja"] },
  { id: 30, label: "León", names: [] },
  { id: 31, label: "Lleida", names: ["Lérida"] },
  { id: 32, label: "Lugo", names: [] },
  { id: 33, label: "Madrid", names: [] },
  { id: 34, label: "Málaga", names: [] },
  { id: 35, label: "Melilla", names: [] },
  { id: 36, label: "Murcia", names: [] },
  { id: 37, label: "Navarra", names: ["Nafarroa"] },
  { id: 38, label: "Ourense", names: ["Orense"] },
  { id: 39, label: "Palencia", names: [] },
  { id: 40, label: "Pontevedra", names: [] },
  { id: 41, label: "Salamanca", names: [] },
  { id: 42, label: "Segovia", names: [] },
  { id: 43, label: "Sevilla", names: [] },
  { id: 44, label: "Soria", names: [] },
  { id: 45, label: "Tarragona", names: [] },
  { id: 46, label: "Santa Cruz de Tenerife", names: ["Tenerife"] },
  { id: 47, label: "Teruel", names: [] },
  { id: 48, label: "Toledo", names: [] },
  { id: 49, label: "Valencia/València", names: ["Valencia", "València"] },
  { id: 50, label: "Valladolid", names: [] },
  { id: 51, label: "Vizcaya/Bizkaia", names: ["Vizcaya", "Bizkaia"] },
  { id: 52, label: "Zamora", names: [] },
  { id: 53, label: "Zaragoza", names: [] },
];

/** Lower case, no accents, single spaces, no punctuation: what two spellings of one name share. */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const BY_NAME: ReadonlyMap<string, Province> = new Map(
  PROVINCES.flatMap((province) =>
    [province.label, ...province.names].map((name) => [normalizeName(name), province] as const),
  ),
);

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row.push(
        Math.min(
          (previous[j] ?? 0) + 1,
          (row[j - 1] ?? 0) + 1,
          (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}

/** Up to `limit` province labels whose names are nearest to `name`, nearest first. */
export function closestProvinces(name: string, limit = 3): string[] {
  const wanted = normalizeName(name);
  const scored = new Map<string, number>();
  for (const [known, province] of BY_NAME) {
    // A prefix or containment is a better hint than edit distance alone.
    const score = known.includes(wanted) || wanted.includes(known) ? 0 : distance(wanted, known);
    scored.set(province.label, Math.min(scored.get(province.label) ?? Infinity, score));
  }
  return [...scored.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([label]) => label);
}

/** The InfoJobs id for a province name, or `invalid_input` suggesting the nearest few. */
export function provinceId(name: string): number {
  const found = BY_NAME.get(normalizeName(name));
  if (found !== undefined) return found.id;
  throw new PontixError(
    "invalid_input",
    `Unknown province "${name.slice(0, 60)}". Closest: ${closestProvinces(name).join(", ")}.`,
    { adapterId: ADAPTER_ID },
  );
}
