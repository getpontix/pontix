import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import type { ExperienceLevel, RemoteMode, SearchQuery } from "./shapes.js";

/**
 * The site's own search URLs, as its filter form spells them (confirmed on live pages, 2026-12-21):
 * `/ofertas-trabajo/?te=react&pr=,263,&en_remoto=,1,&ex=,6,&pagina=2`. Each filter value sits between commas, which
 * is how the form encodes a multi-select with one choice.
 */
const SEARCH_PATH = "/ofertas-trabajo/";

/** The deepest page the search will ask for. */
export const MAX_PAGE = 60;

const invalid = (message: string): PontixError => new PontixError("invalid_input", message, { adapterId: ADAPTER_ID });

/** Province codes as the site's `pr` filter numbers them, under the names its own list uses. */
const PROVINCE_CODES: readonly (readonly [string, number])[] = [
  ["A Coruña", 231], ["Álava", 232], ["Albacete", 233], ["Alicante", 234], ["Almería", 235], ["Asturias", 236], ["Ávila", 237],
  ["Badajoz", 238], ["Baleares", 239], ["Barcelona", 240], ["Bizkaia", 241], ["Burgos", 242], ["Cáceres", 243], ["Cádiz", 244],
  ["Cantabria", 245], ["Castellón", 246], ["Ceuta", 247], ["Ciudad Real", 248], ["Córdoba", 249], ["Cuenca", 250],
  ["Gipuzkoa", 251], ["Girona", 252], ["Granada", 253], ["Guadalajara", 254], ["Huelva", 255], ["Huesca", 256], ["Jaén", 257],
  ["La Rioja", 258], ["Las Palmas", 259], ["León", 260], ["Lugo", 261], ["Lleida", 262], ["Madrid", 263], ["Málaga", 264],
  ["Melilla", 265], ["Murcia", 266], ["Navarra", 267], ["Ourense", 268], ["Palencia", 269], ["Pontevedra", 270],
  ["Salamanca", 271], ["Sta. Cruz de Tenerife", 272], ["Segovia", 273], ["Sevilla", 274], ["Soria", 275], ["Tarragona", 276],
  ["Teruel", 277], ["Toledo", 278], ["Valencia", 279], ["Valladolid", 280], ["Zamora", 281], ["Zaragoza", 282],
];

/** Other ways the same provinces are commonly written. */
const PROVINCE_ALIASES: readonly (readonly [string, number])[] = [
  ["La Coruña", 231], ["Coruña", 231], ["Araba", 232], ["Araba/Álava", 232], ["Illes Balears", 239], ["Islas Baleares", 239],
  ["Vizcaya", 241], ["Guipúzcoa", 251], ["Gerona", 252], ["Lérida", 262], ["Santa Cruz de Tenerife", 272],
  ["Navarra/Nafarroa", 267], ["Orense", 268], ["Castellón/Castelló", 246], ["Alicante/Alacant", 234],
  ["Valencia/València", 279],
];

/** A province name as it is compared: no accents, no dots, lowercase, single spaces. */
function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const PROVINCES = new Map<string, number>([...PROVINCE_CODES, ...PROVINCE_ALIASES].map(([name, code]) => [normalizeName(name), code]));

/** The names the filter accepts, as the site lists them. */
export const PROVINCE_NAMES: readonly string[] = PROVINCE_CODES.map(([name]) => name);

/** The code of a province, by name in any case and with or without accents; undefined when it is not one the site lists. */
export function provinceCode(name: string): number | undefined {
  return PROVINCES.get(normalizeName(name));
}

/** The site's `en_remoto` codes. */
export const REMOTE_CODES: Readonly<Record<RemoteMode, number>> = { remote: 1, onsite: 2, hybrid: 3 };

/** The site's `ex` codes: the minimum experience asked of the candidate. */
export const EXPERIENCE_CODES: Readonly<Record<ExperienceLevel, number>> = { none: 1, "1y": 3, "2y": 4, "3y": 5, "3-5y": 6, "5y+": 7, "10y+": 8 };

/** The absolute URL of one page of a search. Unset filters are left out, and so is `pagina` on page 1. */
export function searchUrl(query: SearchQuery): string {
  const params: [string, string][] = [];
  const keyword = query.keyword?.trim();
  if (keyword) params.push(["te", encodeURIComponent(keyword)]);
  if (query.province !== undefined) {
    const code = provinceCode(query.province);
    if (code === undefined) throw invalid(`"${query.province}" is not a province Tecnoempleo lists. Use one of: ${PROVINCE_NAMES.join(", ")}.`);
    params.push(["pr", `,${code},`]);
  }
  if (query.remote !== undefined) {
    const code = REMOTE_CODES[query.remote];
    if (code === undefined) throw invalid(`"${String(query.remote)}" is not a remote mode. Use remote, onsite or hybrid.`);
    params.push(["en_remoto", `,${code},`]);
  }
  if (query.experience !== undefined) {
    const code = EXPERIENCE_CODES[query.experience];
    if (code === undefined) throw invalid(`"${String(query.experience)}" is not an experience level. Use ${Object.keys(EXPERIENCE_CODES).join(", ")}.`);
    params.push(["ex", `,${code},`]);
  }
  const page = query.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) throw invalid(`The page must be a whole number from 1 to ${MAX_PAGE}.`);
  if (page > 1) params.push(["pagina", String(page)]);
  const queryString = params.length === 0 ? "" : `?${params.map(([key, value]) => `${key}=${value}`).join("&")}`;
  return `${SITE}${SEARCH_PATH}${queryString}`;
}

const OFFER_ID = /^[0-9a-f]{16,40}$/;
const OFFER_PATH_ID = /\/rf-([0-9a-f]{16,40})\/?$/;
const HOST = new URL(SITE).host;

/** Whether `value` is the hex id an offer URL ends with, without the `rf-`. */
export function isOfferId(value: string): boolean {
  return OFFER_ID.test(value);
}

/**
 * The id and canonical URL of an offer URL, or undefined when it is not one: only `https://www.tecnoempleo.com/<slug>/.../rf-<id>`
 * qualifies, so a link to any other host (or a lookalike such as `www.tecnoempleo.com.evil.test`) is never followed.
 * The query string and fragment are dropped.
 */
export function parseOfferUrl(input: string): { id: string; url: string } | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.host !== HOST || url.username !== "" || url.password !== "") return undefined;
  const id = OFFER_PATH_ID.exec(url.pathname)?.[1];
  if (id === undefined) return undefined;
  return { id, url: `${SITE}${url.pathname}` };
}

/** The offer URL a tool was given, validated: throws `invalid_input` for anything that is not an offer on tecnoempleo.com. */
export function offerUrl(input: string): string {
  const parsed = parseOfferUrl(input);
  if (parsed === undefined) throw invalid(`"${input}" is not a Tecnoempleo offer URL. It looks like ${SITE}/<title>/<skills>/rf-<id>; the site has no page for an id alone, so pass the offer URL from tecnoempleo_search_offers.`);
  return parsed.url;
}

/** The id of an offer from its URL (host-checked) or from the bare hex id; throws `invalid_input` otherwise. */
export function offerId(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (isOfferId(trimmed)) return trimmed;
  const parsed = parseOfferUrl(input);
  if (parsed === undefined) throw invalid(`"${input}" is neither a Tecnoempleo offer URL nor an offer id (hex digits).`);
  return parsed.id;
}
