import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, SITE } from "./ids.js";
import type { Listing, ListingDetail, ListingPage, Operation } from "./shapes.js";
import { redactContacts } from "./text.js";
import { hasNextPage, listingPath } from "./urls.js";

/**
 * Reads the JSON the site embeds in its own pages (`<script type="application/json" id="__initial_props__">`)
 * instead of the markup: it is what the page renders from, it is typed, and it carries no layout.
 *
 * Nothing here trusts its shape. A page that lost the script, or whose data no longer has the fields below, is
 * `upstream_changed` rather than an answer with less in it than the page holds.
 */

type Json = Record<string, unknown>;

const changed = (what: string): PontixError =>
  new PontixError("upstream_changed", `Fotocasa's page no longer has ${what}, so it cannot be read reliably. The site probably changed; report this.`, { adapterId: ADAPTER_ID });

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

const SCRIPT_OPEN = /<script\b[^>]*\bid="__initial_props__"[^>]*>/;

/** The page's embedded data. `JSON.parse` of the script body: a `</script>` cannot occur inside valid JSON the site wrote, so the first one ends it. */
export function readInitialProps(html: string): Json {
  const open = SCRIPT_OPEN.exec(html);
  if (open === null) throw changed("its embedded data (the __initial_props__ script)");
  const start = open.index + open[0].length;
  const end = html.indexOf("</script>", start);
  if (end === -1) throw changed("its embedded data (an unterminated script)");
  let parsed: unknown;
  try {
    parsed = JSON.parse(html.slice(start, end));
  } catch (cause) {
    throw new PontixError("upstream_changed", "Fotocasa's embedded data is not valid JSON any more. The site probably changed; report this.", { adapterId: ADAPTER_ID, cause });
  }
  if (!isObject(parsed)) throw changed("its embedded data as an object");
  return parsed;
}

/** `periodicityId` 3 is a monthly rent and 0 a sale. Anything else (a daily or weekly rate, say) is not a price this connector can state honestly. */
function period(periodicity: unknown): "month" | null | undefined {
  if (periodicity === 3) return "month";
  if (periodicity === 0) return null;
  return undefined;
}

/** The site's amenity keys that carry a number (a count, a code) rather than saying a thing is there. */
const NOT_AMENITIES = new Set(["surface", "rooms", "bathrooms", "antiquity", "floor", "orientation", "conservationStatus", "hotWater"]);

const positive = (value: number | undefined | null): number | null => (value === undefined || value === null || value <= 0 ? null : value);

const featureMap = (features: unknown): Map<string, number> => {
  const map = new Map<string, number>();
  if (!Array.isArray(features)) return map;
  for (const entry of features) {
    if (isObject(entry) && typeof entry["key"] === "string" && typeof entry["value"] === "number") map.set(entry["key"], entry["value"]);
  }
  return map;
};

/** `1787841046623` -> `2026-08-27`. */
const dayOf = (timestamp: unknown): string | null => {
  const ms = num(timestamp);
  if (ms === null || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

/** The business behind a listing. The site says `professional` for one and `particular` for a person; only a business is ever named. */
const agencyOf = (clientType: unknown, ...names: unknown[]): string | undefined => {
  if (clientType !== "professional") return undefined;
  for (const name of names) {
    const found = str(name);
    if (found !== null) return found;
  }
  return undefined;
};

const clean = (text: unknown): string | null => {
  const found = str(text);
  return found === null ? null : redactContacts(found);
};

/** One result card, or null when it is not one this connector can state honestly (no id, no link, no price, a rate it does not know). */
function toListing(raw: unknown): Listing | null {
  if (!isObject(raw)) return null;
  const id = num(raw["id"]);
  const detail = isObject(raw["detail"]) ? str(raw["detail"]["es-ES"]) : null;
  const price = num(raw["rawPrice"]);
  const pricePeriod = period(raw["periodicityId"]);
  const type = str(raw["buildingType"]);
  if (id === null || detail === null || price === null || price <= 0 || pricePeriod === undefined || type === null) return null;

  const features = featureMap(raw["features"]);
  const address = isObject(raw["address"]) ? raw["address"] : {};
  const coordinates = isObject(raw["coordinates"]) ? raw["coordinates"] : {};
  const agency = agencyOf(raw["clientType"], raw["clientAlias"]);
  return {
    id: String(id),
    url: new URL(detail, SITE).href,
    propertyType: type,
    propertySubtype: str(raw["buildingSubtype"]),
    priceEur: price,
    pricePeriod,
    sizeM2: positive(features.get("surface")),
    // 0 is how the site spells a studio and also a field it has no value for; either way there is no bedroom count to give.
    rooms: positive(features.get("rooms")),
    bathrooms: positive(features.get("bathrooms")),
    location: str(raw["location"]),
    district: str(address["district"]),
    neighborhood: str(address["neighborhood"]),
    municipality: str(address["municipality"]),
    zipCode: str(address["zipCode"]),
    latitude: num(coordinates["latitude"]),
    longitude: num(coordinates["longitude"]),
    features: [...features.keys()].filter((key) => !NOT_AMENITIES.has(key)),
    temporary: raw["isTemporaryRental"] === true,
    description: clean(raw["description"]),
    published: dayOf(isObject(raw["date"]) ? raw["date"]["timestamp"] : undefined),
    ...(agency === undefined ? {} : { agency }),
  };
}

/** A results page: the listings that can be read, the match total, and how many cards were left out. */
export function parseListingPage(html: string, page: number): ListingPage {
  const props = readInitialProps(html);
  const search = props["initialSearch"];
  const result = isObject(search) ? search["result"] : undefined;
  if (!isObject(result)) throw changed("its search results");
  const total = num(result["count"]);
  const cards = result["realEstates"];
  if (total === null || !Array.isArray(cards)) throw changed("a match count and a list of listings");

  const listings: Listing[] = [];
  let skipped = 0;
  for (const card of cards) {
    const listing = toListing(card);
    if (listing === null) skipped += 1;
    else listings.push(listing);
  }
  // A page that should hold results and holds none is the site changing, not an empty search: the total says
  // there is more to see, and only a page past the last one is honestly empty. `result` also carries similar
  // listings from other places (`adjacentRealEstates`); they are not the search's and are never read.
  if (cards.length === 0 && hasNextPage(page - 1, total)) throw changed("the listings its own match count promises");
  // Every card unreadable is the cards' shape changing (a renamed price field, say), not a page of odd listings.
  if (cards.length > 0 && listings.length === 0) throw changed("listing cards it can read");
  return { total, page, hasNextPage: hasNextPage(page, total), listings, skipped };
}

/** What the page's feature list says, by the site's own label: `floor` -> `Bajos`. Only text values; the energy rating and the like are objects. */
function featureTexts(entries: unknown): Map<string, string> {
  const texts = new Map<string, string>();
  if (!Array.isArray(entries)) return texts;
  for (const entry of entries) {
    if (!isObject(entry)) continue;
    const label = str(entry["label"]);
    const value = str(entry["value"]);
    if (label !== null && value !== null) texts.set(label, value);
  }
  return texts;
}

const yesNo = (value: unknown): boolean | null => (value === "YES" ? true : value === "NO" ? false : null);

/** The page's typed feature list (`{type: "ELEVATOR", value: "YES"}`), by type. Its values are codes; the legacy list above has them in Spanish. */
function typedFeatures(entries: unknown): Map<string, unknown> {
  const typed = new Map<string, unknown>();
  if (!Array.isArray(entries)) return typed;
  for (const entry of entries) {
    if (isObject(entry) && typeof entry["type"] === "string") typed.set(entry["type"], entry["value"]);
  }
  return typed;
}

const OPERATION: Readonly<Record<number, Operation>> = { 1: "sale", 3: "rent" };

export type DetailOutcome = { found: true; listing: ListingDetail } | { found: false };

/**
 * One listing's page. When the id does not exist under the operation asked for, the site sends the visitor to a
 * search page with `?propertyNotFound`, which has no listing data: that is `found: false`, not a change.
 */
export function parseListingDetail(html: string, id: string): DetailOutcome {
  const props = readInitialProps(html);
  const entity = props["realEstateAdDetailEntityV2"];
  const legacy = props["realEstate"];
  if (entity === undefined && legacy === undefined && isObject(props["initialSearch"])) return { found: false };
  if (!isObject(entity) || !isObject(legacy)) throw changed("the listing's data");
  if (String(num(entity["propertyId"])) !== id) throw changed("the id it was asked for");

  const price = isObject(entity["price"]) ? entity["price"] : {};
  const amount = num(price["amount"]);
  const pricePeriod = period(price["periodicity"]);
  if (amount === null || amount <= 0 || pricePeriod === undefined) throw changed("the listing's price");

  const address = isObject(entity["address"]) ? entity["address"] : {};
  const street = isObject(address["street"]) ? str(address["street"]["name"]) : null;
  const coordinates = isObject(address["coordinates"]) ? address["coordinates"] : {};
  const features = isObject(legacy["features"]) ? legacy["features"] : {};
  const texts = featureTexts(legacy["featuresList"]);
  const typed = typedFeatures(entity["features"]);
  const agencyInfo = isObject(entity["agency"]) ? entity["agency"] : {};
  const agency = agencyOf(agencyInfo["type"], agencyInfo["alias"], agencyInfo["name"]);
  const extras = Array.isArray(entity["extraFeatures"]) ? entity["extraFeatures"].map(str).filter((extra): extra is string => extra !== null) : [];
  const title = str(props["propertyTitle"]);
  if (title === null) throw changed("the listing's title");

  // The page's own URL for the listing, in Spanish; the others are translations of it.
  const uris = Array.isArray(entity["uris"]) ? entity["uris"] : [];
  const spanish = uris.find((uri): uri is Json => isObject(uri) && uri["language"] === "es_ES");
  const path = spanish === undefined ? null : str(spanish["value"]);

  const positiveOf = (value: unknown): number | null => positive(num(value));
  const operation = OPERATION[num(entity["transactionTypeId"]) ?? 0] ?? null;
  // Without the page's own link, build one that still says rent or sale: the site sends a listing asked for under
  // the wrong operation to a search page. With the operation unknown too, there is no honest link to give.
  const url = path !== null ? new URL(path, SITE).href : operation === null ? null : new URL(listingPath(operation, id), SITE).href;
  return {
    found: true,
    listing: {
      id,
      url,
      title,
      operation,
      propertyType: str(legacy["buildingType"]),
      propertySubtype: str(legacy["buildingSubtype"]),
      street,
      neighborhood: str(address["neighborhood"]),
      district: str(address["municipality"]),
      municipality: str(address["locality"]),
      province: str(address["province"]),
      zipCode: str(address["zipCode"]),
      latitude: num(coordinates["lat"]),
      longitude: num(coordinates["lng"]),
      priceEur: amount,
      pricePeriod,
      sizeM2: positiveOf(features["surface"]),
      rooms: positiveOf(features["rooms"]),
      bathrooms: positiveOf(features["bathrooms"]),
      floor: texts.get("floor") ?? null,
      antiquity: texts.get("antiquity") ?? null,
      conservation: texts.get("conservationState") ?? null,
      orientation: texts.get("orientation") ?? null,
      elevator: yesNo(typed.get("ELEVATOR")),
      furnished: yesNo(typed.get("FURNISHED")),
      temporary: entity["isTemporaryRental"] === true,
      extras,
      description: clean(entity["description"]),
      published: str(entity["creationDate"])?.slice(0, 10) ?? null,
      ...(agency === undefined ? {} : { agency }),
    },
  };
}
