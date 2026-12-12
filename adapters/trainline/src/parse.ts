import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./ids.js";
import type { Fare, FareType, Journey, JourneyList, Station } from "./shapes.js";

function changed(what: string): PontixError {
  return new PontixError("upstream_changed", `Trainline's ${what} no longer has the shape this connector reads.`, { adapterId: ADAPTER_ID });
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** A map keyed by id, which is how the answer holds journeys, legs, sections, alternatives, fares, locations and carriers. */
function table(value: unknown, what: string): Obj {
  if (!isObj(value)) throw changed(what);
  return value;
}

/** The station list answer: `{ searchLocations: [{ code, name, locationType }] }`. Entries without a code or a name are skipped. */
export function parseStations(raw: unknown): Station[] {
  const list = isObj(raw) ? raw["searchLocations"] : undefined;
  if (!Array.isArray(list)) throw changed("station list");
  const out: Station[] = [];
  for (const entry of list) {
    if (!isObj(entry)) continue;
    const id = str(entry["code"]);
    const name = str(entry["name"]);
    if (id === undefined || name === undefined) continue;
    const country = str(entry["countryCode"]);
    out.push({ id, name, type: str(entry["locationType"]) ?? "station", ...(country === undefined ? {} : { country }) });
  }
  return out;
}

/** `2026-12-29T06:09:00+01:00` to its local date and time. The stamp already carries the station's own clock. */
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

const round = (value: number): number => Math.round(value * 100) / 100;

const money = (value: unknown): number | undefined => {
  const amount = isObj(value) ? value["amount"] : undefined;
  return typeof amount === "number" && Number.isFinite(amount) ? round(amount) : undefined;
};

/** Trainline's data names iryo's company ILSA; the brand travellers know is iryo. */
export function carrierName(name: string): string {
  return name === "ILSA" ? "iryo" : name;
}

/** Everything the answer holds that a journey is read against. */
interface Reference {
  journeys: Obj;
  legs: Obj;
  sections: Obj;
  alternatives: Obj;
  fares: Obj;
  carriers: Obj;
  locations: Obj;
  fareTypes: Obj;
}

const lookup = (from: Obj, id: unknown): Obj | undefined => {
  const found = typeof id === "string" ? from[id] : undefined;
  return isObj(found) ? found : undefined;
};

/** One alternative of a section: what a traveller can buy for that stretch, and what Trainline calls it. */
function readAlternative(alternativeId: unknown, ref: Reference, fareTypes: Map<string, FareType>): Fare | undefined {
  const alternative = lookup(ref.alternatives, alternativeId);
  const priceEur = alternative === undefined ? undefined : money(alternative["price"]);
  if (alternative === undefined || priceEur === undefined) return undefined;
  const names: string[] = [];
  let limited = false;
  for (const fareId of Array.isArray(alternative["fares"]) ? alternative["fares"] : []) {
    const fare = lookup(ref.fares, fareId);
    if (fare === undefined) continue;
    const availability = isObj(fare["availability"]) ? fare["availability"]["status"] : undefined;
    if (availability === "limited") limited = true;
    const type = lookup(ref.fareTypes, fare["fareType"]);
    const name = type === undefined ? undefined : str(type["name"]);
    if (name === undefined) continue;
    if (!names.includes(name)) names.push(name);
    if (!fareTypes.has(name)) fareTypes.set(name, { name, description: str(type?.["conditionsSummary"]) ?? "" });
  }
  return { name: names.length === 0 ? "Fare" : names.join(" + "), priceEur, limited };
}

/**
 * The fares of a journey. A journey of one section lists every alternative of it.
 * A journey of several sections (changes sold as separate tickets) cannot be bought as any one of
 * them, so it carries one fare: the cheapest of each section added up, named after the cheapest ones.
 * Only one-section journeys were seen live; the several-section case is read from the shape alone.
 */
function readFares(sectionIds: readonly unknown[], ref: Reference, fareTypes: Map<string, FareType>): Fare[] {
  const perSection = sectionIds.map((sectionId) => {
    const section = lookup(ref.sections, sectionId);
    const alternatives = section !== undefined && Array.isArray(section["alternatives"]) ? section["alternatives"] : [];
    return alternatives.map((id) => readAlternative(id, ref, fareTypes)).filter((fare): fare is Fare => fare !== undefined);
  });
  const sold = perSection.filter((fares) => fares.length > 0);
  if (sold.length === 0 || sold.length < perSection.length) return [];
  if (sold.length === 1) return [...(sold[0] as Fare[])].sort((a, b) => a.priceEur - b.priceEur);
  const cheapest = sold.map((fares) => [...fares].sort((a, b) => a.priceEur - b.priceEur)[0] as Fare);
  return [
    {
      name: cheapest.map((fare) => fare.name).join(" + "),
      priceEur: round(cheapest.reduce((sum, fare) => sum + fare.priceEur, 0)),
      limited: cheapest.some((fare) => fare.limited),
    },
  ];
}

function toJourney(journey: Obj, index: number, ref: Reference, fareTypes: Map<string, FareType>): Journey {
  const legIds = Array.isArray(journey["legs"]) ? journey["legs"] : [];
  const legs = legIds.map((id) => lookup(ref.legs, id)).filter((leg): leg is Obj => leg !== undefined);
  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  const departure = splitStamp(journey["departAt"] ?? firstLeg?.["departAt"]);
  const arrival = splitStamp(journey["arriveAt"] ?? lastLeg?.["arriveAt"]);
  if (firstLeg === undefined || lastLeg === undefined || departure === undefined || arrival === undefined || legs.length !== legIds.length) {
    throw changed("journey list");
  }
  const place = (leg: Obj, key: string): string => {
    const id = str(leg[key]);
    const location = lookup(ref.locations, id);
    return (location === undefined ? undefined : str(location["name"])) ?? id ?? "";
  };
  const carriers: string[] = [];
  for (const leg of legs) {
    const carrier = lookup(ref.carriers, leg["carrier"]);
    const name = carrier === undefined ? undefined : str(carrier["name"]);
    if (name !== undefined && !carriers.includes(carrierName(name))) carriers.push(carrierName(name));
  }
  const fares = readFares(Array.isArray(journey["sections"]) ? journey["sections"] : [], ref, fareTypes);
  return {
    index,
    departureDate: departure.date,
    departureTime: departure.time,
    arrivalDate: arrival.date,
    arrivalTime: arrival.time,
    originName: place(firstLeg, "departureLocation"),
    destinationName: place(lastLeg, "arrivalLocation"),
    carriers,
    trains: legs.map((leg) => [str(leg["transportDesignation"]), str(leg["timetableId"])].filter((part) => part !== undefined).join(" ")).filter((train) => train !== ""),
    changes: legs.length - 1,
    durationMinutes: parseDuration(journey["duration"]),
    bookable: fares.length > 0,
    fares,
    cheapestEur: fares[0]?.priceEur ?? null,
  };
}

/**
 * The journey search answer: `data.journeySearch` holds journeys, legs, sections, alternatives and fares as
 * tables keyed by id, and `data` holds the carriers, locations and fare types they point to.
 * A day with no train has an empty journey table and is an empty list; anything else that does not look
 * like a search is `upstream_changed`. Journeys come back in departure order.
 */
export function parseJourneys(raw: unknown): JourneyList {
  const data = isObj(raw) ? raw["data"] : undefined;
  const search = isObj(data) ? data["journeySearch"] : undefined;
  if (!isObj(data) || !isObj(search)) throw changed("journey list");
  const ref: Reference = {
    journeys: table(search["journeys"], "journey list"),
    legs: table(search["legs"] ?? {}, "journey list"),
    sections: table(search["sections"] ?? {}, "journey list"),
    alternatives: table(search["alternatives"] ?? {}, "journey list"),
    fares: table(search["fares"] ?? {}, "journey list"),
    carriers: table(data["carriers"] ?? {}, "journey list"),
    locations: table(data["locations"] ?? {}, "journey list"),
    fareTypes: table(data["fareTypes"] ?? {}, "journey list"),
  };
  const fareTypes = new Map<string, FareType>();
  const ordered = Object.values(ref.journeys)
    .filter(isObj)
    .sort((a, b) => String(a["departAt"] ?? "").localeCompare(String(b["departAt"] ?? "")));
  const journeys = ordered.map((journey, position) => toJourney(journey, position + 1, ref, fareTypes));
  return { journeys, fareTypes: [...fareTypes.values()] };
}
