/**
 * Small text helpers for reading idealista's server-rendered HTML without a DOM dependency: entity decoding,
 * tag stripping, Spanish number formats and the redaction of contact details.
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", ordm: "º", ordf: "ª", middot: "·", hellip: "…",
  ndash: "–", mdash: "—", laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", deg: "°", sup2: "²", iexcl: "¡", iquest: "¿",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú",
  agrave: "à", egrave: "è", igrave: "ì", ograve: "ò", ugrave: "ù", Agrave: "À", Egrave: "È", Ograve: "Ò",
  ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü", ccedil: "ç", Ccedil: "Ç", iuml: "ï", euml: "ë", auml: "ä", ouml: "ö",
};

/** Decodes the HTML entities the site uses, named and numeric. An unknown one is left as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,8}));/g, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex as string, 16);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
    return String.fromCodePoint(code);
  });
}

/** The visible lines of a fragment: block ends become line breaks, tags go, entities decode, blanks collapse. */
export function linesOf(html: string): string[] {
  return decodeEntities(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>|<\/(?:p|div|li|span|h\d|a|strong|button)>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  )
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
}

/** The visible text of a fragment on one line. */
export function textOf(html: string): string {
  return decodeEntities(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** The value of one attribute of a start tag, decoded; undefined when the tag has none. */
export function attr(tag: string, name: string): string | undefined {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  const value = found?.[1] ?? found?.[2];
  return value === undefined ? undefined : decodeEntities(value);
}

/** `1.200` -> 1200, `30,50` -> 30.5, `52` -> 52. Dots are thousands separators and the comma is the decimal mark, as Spanish writes them. */
export function spanishNumber(text: string): number | null {
  const clean = text.trim();
  if (!/^\d[\d.]*(?:,\d+)?$/.test(clean)) return null;
  const value = Number(clean.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

export interface Price {
  amount: number;
  /** `month` when the text says `/mes`. */
  period: "month" | null;
}

/** `1.200 €/mes`, `1.200€/mes` or `610.000 €`. */
export function parsePrice(text: string): Price | null {
  const found = /(\d[\d.]*(?:,\d+)?)\s*€\s*(\/\s*mes)?/.exec(text);
  const amount = found?.[1] === undefined ? null : spanishNumber(found[1]);
  if (amount === null || found === null) return null;
  return { amount, period: found[2] === undefined ? null : "month" };
}

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix. */
const PHONE = /(?<![\w.,])(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;

/** Replaces emails and Spanish phone numbers in text an advertiser wrote with `[redacted]`, so contact details never reach the model. */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}
