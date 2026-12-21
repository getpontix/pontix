/**
 * Plain text out of the site's HTML, and redaction of contact details in the text advertisers write.
 */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú",
  ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü", ccedil: "ç", Ccedil: "Ç",
  agrave: "à", egrave: "è", ograve: "ò", iexcl: "¡", iquest: "¿",
  ordf: "ª", ordm: "º", euro: "€", hellip: "…", ndash: "–", mdash: "—",
  laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

function codePoint(value: number, fallback: string): string {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : fallback;
}

/** Decodes the HTML entities the site writes: the common named ones and every numeric one. An unknown name stays as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (dec !== undefined) return codePoint(Number.parseInt(dec, 10), whole);
    if (hex !== undefined) return codePoint(Number.parseInt(hex, 16), whole);
    return (name !== undefined ? NAMED[name] : undefined) ?? whole;
  });
}

/** Collapses every run of whitespace (newlines and tabs included) to one space and trims. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Markup to one line of plain text: `<br>` and block ends become spaces, other tags go, entities are decoded, whitespace is collapsed. */
export function htmlToText(html: string): string {
  const withoutTags = html
    .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)\s*>/gi, " ")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr)\s*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return collapseWhitespace(decodeEntities(withoutTags));
}

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix. */
const PHONE = /(?<![\w.,])(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;

/** Replaces emails and Spanish phone numbers in text an advertiser wrote with `[redacted]`, so contact details never reach the model. */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);
}
