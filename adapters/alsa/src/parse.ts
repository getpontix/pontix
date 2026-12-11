import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";
import type { Fare, FarePackage, Journey, Station, Stop } from "./shapes.js";

function changed(what: string): PontixError {
  return new PontixError("upstream_changed", `ALSA's ${what} no longer has the shape this connector reads.`, { adapterId: ADAPTER_ID });
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined);

/** Lower case, no accents, single spaces: what a query and a station name are compared as. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function toStop(raw: unknown): Stop | undefined {
  if (!isObj(raw)) return undefined;
  const id = str(raw["id"]);
  const name = str(raw["name"]);
  if (id === undefined || name === undefined) return undefined;
  return { id, name, province: str(raw["provincecountryName"]) ?? "" };
}

/** The list of origins or destinations, whichever the site sent. */
export function parseStations(raw: unknown): Station[] {
  if (!Array.isArray(raw)) throw changed("station list");
  const out: Station[] = [];
  for (const entry of raw) {
    const stop = toStop(entry);
    if (stop === undefined || !isObj(entry)) continue;
    const stops = (Array.isArray(entry["stopsList"]) ? entry["stopsList"] : []).map(toStop).filter((s): s is Stop => s !== undefined);
    const haystack = [stop.name, str(entry["nameAutocomplete"]), str(entry["simplifiedName"]), ...stops.map((s) => s.name)];
    out.push({ ...stop, stops, searchText: fold(haystack.filter((part): part is string => part !== undefined).join(" ")) });
  }
  return out;
}

/** Every word of the query must be in the station (or one of its stops), any case, accents ignored. */
export function matchStations(stations: readonly Station[], query: string): Station[] {
  const words = fold(query).split(" ").filter((word) => word !== "");
  return stations.filter((station) => words.every((word) => station.searchText.includes(word)));
}

/** The Liferay CSRF token the page carries, or undefined when it is not there. */
export function extractAuthToken(html: string): string | undefined {
  return /authToken\s*=\s*'([^']+)'/.exec(html)?.[1];
}

/** "12/12/2026 06:15" to its date (`2026-12-12`) and time (`06:15`). */
export function splitDateTime(value: unknown): { date: string; time: string } | undefined {
  const match = typeof value === "string" ? /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})$/.exec(value) : null;
  return match === null ? undefined : { date: `${match[3]}-${match[2]}-${match[1]}`, time: match[4] as string };
}

const price = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function toFare(raw: unknown): Fare | undefined {
  if (!isObj(raw)) return undefined;
  const priceEur = price(raw["price"]);
  const name = str(raw["fareName"]);
  if (priceEur === undefined || name === undefined) return undefined;
  return { name, description: str(raw["fareTypeDescription"]) ?? "", priceEur };
}

/**
 * Minutes on the road. The site's `takes` packs hours and minutes as HMM (530 is 5 h 30), so the epoch-ms
 * departure and arrival are preferred and `takes` is decoded only when they are missing.
 */
function durationOf(raw: Obj): number | null {
  const departure = raw["departureDate"];
  const arrival = raw["arrivalDate"];
  if (typeof departure === "number" && typeof arrival === "number" && Number.isFinite(departure) && Number.isFinite(arrival) && arrival >= departure) {
    return Math.round((arrival - departure) / 60_000);
  }
  const takes = raw["takes"];
  return typeof takes === "number" && Number.isFinite(takes) && takes >= 0 ? Math.floor(takes / 100) * 60 + (takes % 100) : null;
}

function toJourney(raw: unknown): Journey | undefined {
  if (!isObj(raw)) return undefined;
  const departure = splitDateTime(raw["departureDataToFilter"]);
  const arrival = splitDateTime(raw["arrivalDataToFilter"]);
  const index = raw["index"];
  const originId = str(raw["originId"]);
  const destinationId = str(raw["destinationId"]);
  if (departure === undefined || arrival === undefined || typeof index !== "number" || originId === undefined || destinationId === undefined) {
    return undefined;
  }
  const characteristics = isObj(raw["busCharacteristic"]) ? raw["busCharacteristic"] : {};
  const list = Array.isArray(characteristics["characteristicList"]) ? characteristics["characteristicList"] : [];
  const fares = (Array.isArray(raw["fares"]) ? raw["fares"] : []).map(toFare).filter((fare): fare is Fare => fare !== undefined);
  return {
    index,
    departureDate: departure.date,
    departureTime: departure.time,
    arrivalDate: arrival.date,
    arrivalTime: arrival.time,
    originId,
    originName: str(raw["originName"]) ?? "",
    destinationId,
    destinationName: str(raw["destinationName"]) ?? "",
    line: str(raw["lineName"]) || null,
    serviceTypes: (Array.isArray(raw["serviceTypeDescList"]) ? raw["serviceTypeDescList"] : []).filter((s): s is string => typeof s === "string"),
    transfers: typeof raw["transfersNumber"] === "number" ? raw["transfersNumber"] : 0,
    durationMinutes: durationOf(raw),
    nightBus: characteristics["isNightBus"] === true,
    wifi: list.some((entry) => isObj(entry) && entry["description"] === "WIFI"),
    bookable: raw["canBeSold"] === "V",
    fares,
    cheapestEur: fares.length === 0 ? null : Math.min(...fares.map((fare) => fare.priceEur)),
  };
}

export function parseJourneys(raw: unknown): Journey[] {
  if (!isObj(raw) || !Array.isArray(raw["journeys"])) throw changed("journey list");
  return raw["journeys"].map(toJourney).filter((journey): journey is Journey => journey !== undefined);
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", euro: "\u20AC", iexcl: "\u00A1", iquest: "\u00BF",
  ordm: "\u00BA", ordf: "\u00AA", middot: "\u00B7", hellip: "\u2026", ndash: "\u2013", mdash: "\u2014", laquo: "\u00AB", raquo: "\u00BB",
  aacute: "\u00E1", eacute: "\u00E9", iacute: "\u00ED", oacute: "\u00F3", uacute: "\u00FA", ntilde: "\u00F1", uuml: "\u00FC",
  Aacute: "\u00C1", Eacute: "\u00C9", Iacute: "\u00CD", Oacute: "\u00D3", Uacute: "\u00DA", Ntilde: "\u00D1", Uuml: "\u00DC",
  agrave: "\u00E0", egrave: "\u00E8", ograve: "\u00F2", ccedil: "\u00E7", Ccedil: "\u00C7", copy: "\u00A9", reg: "\u00AE",
  deg: "\u00B0", times: "\u00D7", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D", bull: "\u2022",
};

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex ?? "", 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** HTML to the text a person reads: tags dropped, entities decoded, white space collapsed. */
export function stripHtml(html: string): string {
  // Decoding runs once, after the tags are gone, so `&lt;b&gt;` stays text and `&amp;lt;` is not decoded twice.
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/p>/gi, " ")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function observations(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => (isObj(entry) && typeof entry["description"] === "string" ? stripHtml(entry["description"]) : ""))
    .filter((text) => text !== "");
}

export function parsePackages(raw: unknown): FarePackage[] {
  if (!isObj(raw) || !Array.isArray(raw["packageFareList"])) throw changed("fare package list");
  const out: FarePackage[] = [];
  for (const entry of raw["packageFareList"]) {
    if (!isObj(entry)) continue;
    const id = str(entry["farePackageId"]);
    const name = str(entry["packageName"]);
    const priceEur = price(entry["packagePrice"]);
    if (id === undefined || name === undefined || priceEur === undefined) continue;
    out.push({
      id,
      name,
      priceEur,
      genericPriceEur: price(entry["genericPackagePrice"]) ?? priceEur,
      recommended: entry["recommended"] === true,
      enabled: entry["enabled"] === true,
      includes: observations(entry["packageObservations"]),
      conditions: observations(entry["packageObservationsOther"]),
    });
  }
  return out;
}
