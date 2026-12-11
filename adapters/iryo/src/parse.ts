import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";
import type { Fare, FareType, Journey, JourneyList, Station } from "./shapes.js";

function changed(what: string): PontixError {
  return new PontixError("upstream_changed", `iryo's ${what} no longer has the shape this connector reads.`, { adapterId: ADAPTER_ID });
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined);

/** The first string found under `key`, at any depth: the site nests its config and moves it between releases. */
export function findString(value: unknown, key: string): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findString(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isObj(value)) return undefined;
  const own = value[key];
  if (typeof own === "string" && own !== "") return own;
  for (const child of Object.values(value)) {
    const found = findString(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Lower case, no accents, single spaces: what a query and a station name are compared as. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The station list answer: `{ data: [...] }`. */
export function parseStations(raw: unknown): Station[] {
  const list = isObj(raw) ? raw["data"] : undefined;
  if (!Array.isArray(list)) throw changed("station list");
  const out: Station[] = [];
  for (const entry of list) {
    if (!isObj(entry)) continue;
    const id = str(entry["uicStationCode"]);
    const name = str(entry["name"]);
    if (id === undefined || name === undefined) continue;
    const city = str(entry["city"]) ?? "";
    const shortCode = str(entry["shortCode"]) ?? "";
    const children = (Array.isArray(entry["childStations"]) ? entry["childStations"] : []).map(str).filter((child): child is string => child !== undefined);
    out.push({ id, name, city, shortCode, children, searchText: fold(`${name} ${city} ${shortCode}`) });
  }
  return out;
}

/** Every word of the query must be in the station's name, city or short code, any case, accents ignored. */
export function matchStations(stations: readonly Station[], query: string): Station[] {
  const words = fold(query).split(" ").filter((word) => word !== "");
  return stations.filter((station) => words.every((word) => station.searchText.includes(word)));
}

/** `2026-12-29T06:09:00+0100` to its local date and time. The stamp already carries the station's own clock. */
function splitStamp(value: unknown): { date: string; time: string } | undefined {
  const match = typeof value === "string" ? /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value) : null;
  return match === null || match === undefined ? undefined : { date: match[1] as string, time: match[2] as string };
}

/** `PT3H16M` (ISO 8601, with an optional day part) to minutes. */
export function parseDuration(value: unknown): number | null {
  const match = typeof value === "string" ? /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?$/.exec(value) : null;
  if (match === null || match === undefined || value === "P" || value === "PT") return null;
  return Number(match[1] ?? 0) * 1440 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

const money = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined);

/** What a fare is called and says, by the text index the bundle points to, or by its product code. */
function fareText(item: Obj, texts: readonly unknown[], names: readonly unknown[]): { name?: string; description?: string } {
  const text = typeof item["texts_idx"] === "number" ? texts[item["texts_idx"]] : undefined;
  if (isObj(text) && str(text["name"]) !== undefined) {
    const description = str(text["description"]);
    return { name: str(text["name"]) as string, ...(description === undefined ? {} : { description }) };
  }
  const code = str(item["product_code"]);
  const named = names.find((entry) => isObj(entry) && Array.isArray(entry["products"]) && code !== undefined && entry["products"].includes(code));
  if (isObj(named) && str(named["name"]) !== undefined) {
    const description = str(named["description"]);
    return { name: str(named["name"]) as string, ...(description === undefined ? {} : { description }) };
  }
  return {};
}

function toJourney(route: unknown, index: number, stations: ReadonlyMap<string, string>, texts: readonly unknown[], names: readonly unknown[], fareTypes: Map<string, FareType>): Journey {
  if (!isObj(route) || !Array.isArray(route["legs"]) || route["legs"].length === 0) throw changed("journey list");
  const legs = route["legs"].filter(isObj);
  const first = legs[0]?.["departure_station"];
  const last = legs[legs.length - 1]?.["arrival_station"];
  const departure = isObj(first) ? splitStamp(first["departure_timestamp"]) : undefined;
  const arrival = isObj(last) ? splitStamp(last["arrival_timestamp"]) : undefined;
  const originId = isObj(first) ? str(first["_u_i_c_station_code"]) : undefined;
  const destinationId = isObj(last) ? str(last["_u_i_c_station_code"]) : undefined;
  if (departure === undefined || arrival === undefined || originId === undefined || destinationId === undefined) throw changed("journey list");

  const fares: Fare[] = [];
  for (const bundle of Array.isArray(route["bundles"]) ? route["bundles"] : []) {
    if (!isObj(bundle)) continue;
    const priceEur = money(bundle["price"]);
    const family = str(bundle["product_family_id"]);
    if (priceEur === undefined || family === undefined) continue;
    const item = Array.isArray(bundle["items"]) ? bundle["items"].find(isObj) : undefined;
    const { name, description } = item === undefined ? {} : fareText(item, texts, names);
    const label = name ?? family;
    fares.push({ family, name: label, priceEur });
    if (!fareTypes.has(label)) fareTypes.set(label, { name: label, description: description ?? "" });
  }
  fares.sort((a, b) => a.priceEur - b.priceEur);

  const transfers = Array.isArray(route["transfers"]) ? route["transfers"].length : 0;
  const availability = route["bundle_availability"];
  return {
    index,
    departureDate: departure.date,
    departureTime: departure.time,
    arrivalDate: arrival.date,
    arrivalTime: arrival.time,
    originId,
    originName: stations.get(originId) ?? originId,
    destinationId,
    destinationName: stations.get(destinationId) ?? destinationId,
    trains: legs.map((leg) => str(leg["service_name"])).filter((train): train is string => train !== undefined),
    // A route of two legs has changed trains once, whatever the transfer list says.
    transfers: Math.max(transfers, legs.length - 1),
    durationMinutes: parseDuration(route["travel_duration"]),
    bookable: isObj(availability) ? availability["availability"] !== false : true,
    fares,
    cheapestEur: fares[0]?.priceEur ?? null,
  };
}

/**
 * The availability search answer: `data.offer.travels[0].routes`. A day with no
 * train carries no travels and is an empty list; anything else that does not
 * look like an offer is `upstream_changed`.
 */
export function parseJourneys(raw: unknown, stations: readonly Station[]): JourneyList {
  const data = isObj(raw) ? raw["data"] : undefined;
  if (!isObj(data)) throw changed("journey list");
  const offer = data["offer"];
  if (offer === undefined || offer === null) return { journeys: [], fareTypes: [] };
  if (!isObj(offer)) throw changed("journey list");
  const travel = Array.isArray(offer["travels"]) ? offer["travels"][0] : undefined;
  if (travel === undefined) return { journeys: [], fareTypes: [] };
  if (!isObj(travel) || !Array.isArray(travel["routes"])) throw changed("journey list");

  const names = new Map(stations.map((station) => [station.id, station.name]));
  const texts = Array.isArray(offer["texts"]) ? offer["texts"] : [];
  const proposals = offer["commercial_proposals"];
  const productNames = isObj(proposals) && Array.isArray(proposals["names"]) ? proposals["names"] : [];
  const fareTypes = new Map<string, FareType>();
  const journeys = travel["routes"].map((route, position) => toJourney(route, position + 1, names, texts, productNames, fareTypes));
  return { journeys, fareTypes: [...fareTypes.values()] };
}
