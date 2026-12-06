import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { SITE_ORIGIN } from "./session.js";

/**
 * What the two offer tools share: the places `mappers.json` cannot reach and
 * the small conversions both need.
 */

/**
 * The shape of an offer code as the capture showed it: thirty lowercase letters
 * and digits. Looser than that on purpose (length and case), because the code
 * is a path segment and the point of checking is to keep anything else, a slash
 * or a `..`, out of it, not to certify InfoJobs' code format.
 */
export const OFFER_CODE = /^[a-z0-9]{20,40}$/i;

export function assertOfferCode(code: string): void {
  if (!OFFER_CODE.test(code)) {
    throw new PontixError(
      "invalid_input",
      "code must be an offer code returned by infojobs_search_offers: letters and digits only.",
      { adapterId: ADAPTER_ID },
    );
  }
}

/** The address a code opens on the site; confirmed to answer 200 without a redirect. */
export function offerPage(code: string): string {
  return `${SITE_ORIGIN}/of-i${code}`;
}

/**
 * The public address of a search row.
 *
 * The API's `link` is protocol-relative and carries tracking parameters
 * (`applicationOrigin`, `page`, `sortBy`), so the query is dropped and the
 * scheme added. A link that is missing, or points anywhere but infojobs.net, is
 * replaced by the page built from the code, so a model is never handed an
 * address the site did not write.
 */
export function offerUrl(link: unknown, code: string): string {
  if (typeof link === "string" && link.startsWith("//www.infojobs.net/")) {
    return `https:${link.split("?")[0]}`;
  }
  return offerPage(code);
}

export function readKey(container: unknown, key: string): unknown {
  if (typeof container !== "object" || container === null) return undefined;
  return (container as Record<string, unknown>)[key];
}

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix. */
const PHONE = /(?<![\w.,])(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;

/**
 * Replaces emails and Spanish phone numbers in text an employer wrote with
 * `[redacted]`, so contact details never reach the model. Prices, years and
 * versions are shorter than nine digits and are left alone.
 */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * The offer description is rich text. A model wants the words, not the
 * `style="margin:0px 0px 16px"`, so block ends become line breaks, list items
 * become dashes and every other tag goes. Entities are decoded in one pass,
 * after the tags are gone, so `&lt;b&gt;` stays text instead of turning back
 * into markup. Not a sanitizer: the output is plain text for a model, never HTML.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(/<\s*\/\s*(p|div|ul|ol|h[1-6]|li)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
      if (entity.startsWith("#")) {
        const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[entity.toLowerCase()] ?? whole;
    });
  return text
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
