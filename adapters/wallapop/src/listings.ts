import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/**
 * What the two listing tools share: the places `mappers.json` cannot reach and
 * the small conversions both need.
 */

/** The public page of an ad. The mobile API hands over a slug; the site builds the address. */
const ITEM_PAGE = "https://es.wallapop.com/item/";

export function listingUrl(webSlug: string): string {
  return `${ITEM_PAGE}${webSlug}`;
}

/**
 * `{ flag: true }` is how Wallapop writes a boolean (`reserved`,
 * `supports_shipping`). `mappers.json` coerces to text, numbers and counts and
 * nothing else, so a boolean cannot be read there; it is read here, and a value
 * that is absent or shaped otherwise is `null` rather than a guessed `false`.
 */
export function readFlag(container: unknown, key: string, inner = "flag"): boolean | null {
  const wrapper = readKey(container, key);
  const value = inner === "" ? wrapper : readKey(wrapper, inner);
  return typeof value === "boolean" ? value : null;
}

export function readKey(container: unknown, key: string): unknown {
  if (typeof container !== "object" || container === null) return undefined;
  return (container as Record<string, unknown>)[key];
}

/**
 * Whether this ad can be shipped *and* its seller offers it.
 *
 * The capture showed `item_is_shippable: true` beside `user_allows_shipping:
 * false` on real ads: the item is small enough, the seller opted out. A buyer
 * cares about the conjunction, so that is what is reported. Either half
 * missing makes it unknown, not false.
 */
export function readShippingAllowed(shipping: unknown): boolean | null {
  const item = readFlag(shipping, "item_is_shippable", "");
  const seller = readFlag(shipping, "user_allows_shipping", "");
  if (item === false || seller === false) return false;
  if (item === true && seller === true) return true;
  return null;
}

/** An ISO instant from epoch milliseconds, or null for a value that is not a time. */
export function isoFromMs(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix. */
const PHONE = /(?<![\w.,])(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;

/**
 * Replaces emails and Spanish phone numbers in text a seller wrote with
 * `[redacted]`, so contact details never reach the model. Prices, years and
 * versions are shorter than nine digits and are left alone.
 */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in kilometres, to one decimal. */
export function haversineKm(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const rad = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = rad(to.latitude - from.latitude);
  const dLon = rad(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLon / 2) ** 2;
  const km = 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  return Math.round(km * 10) / 10;
}

/**
 * The shape of an ad id as the capture showed it: twelve lowercase letters and
 * digits. Looser than that on purpose (length and case), because the id is a
 * path segment and the point of checking is to keep anything else, a slash or a
 * `..`, out of it, not to certify Wallapop's id format.
 */
export const LISTING_ID = /^[A-Za-z0-9]{6,24}$/;

export function assertListingId(id: string): void {
  if (!LISTING_ID.test(id)) {
    throw new PontixError(
      "invalid_input",
      "listingId must be an id returned by wallapop_search_listings: letters and digits only.",
      { adapterId: ADAPTER_ID },
    );
  }
}
