/**
 * Plain text out of the portal's HTML, and redaction of contact details in the text advertisers write across Europe.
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

/**
 * An advertiser's HTML to plain text that keeps its shape: paragraphs, headings and lists become lines (a blank line
 * between blocks, `- ` before each list item, a line break at `<br>`), raw newlines in the source count as spaces, as
 * a browser reads them, and entities are decoded once. The text is never more than one blank line apart.
 */
export function htmlToParagraphs(html: string): string {
  const marked = html
    .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)\s*>/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(?:p|div|h[1-6]|ul|ol|table|tr)\b[^>]*>/gi, "\n\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(marked)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Turns each `<a href="x">text</a>` into `text (x)` so the address survives `htmlToText`; an address the text already
 * shows is not repeated. The result is still markup: text and address keep their entities, so run `htmlToText` on it
 * once and nothing is decoded twice.
 */
export function linksToText(html: string): string {
  return html.replace(/<a\b[^>]*?\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a\s*>/gi, (_whole, href: string, inner: string) =>
    htmlToText(inner) === decodeEntities(href) ? inner : `${inner} (${href})`,
  );
}

const REDACTED = "[redacted]";
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/*
 * A number may follow a period, comma or slash with no space (`Tel.612345678`), but not a digit and one of those: that is a
 * figure with separators (`1.600.000.000`).
 */
/**
 * Spanish: nine digits starting 6-9, with spaces, dots or dashes between them, and an optional +34 / 0034 prefix.
 * A figure of round millions written with dots (`600.000.000`) is an amount, never a number somebody dials, so it is
 * left alone; a phone written with dots (`612.345.678`) is still redacted.
 */
const PHONE_ES = /(?<!\w)(?<!\d[.,])(?![6-9]\d\d\.000\.000(?!\d))(?:(?:\+|00)34[\s.-]?)?[6-9](?:[\s.-]?\d){8}(?!\d)/g;
/** International: `+` or `00`, a country code, an optional `(0)`, then 7 to 12 more digits with separators. */
const PHONE_INTL = /(?<!\w)(?<!\d[.,])(?:\+|00)\d{1,3}[\s.-]?(?:\(0\)[\s.-]?)?\d(?:[\s.-]?\d){6,11}(?!\d)/g;
/** National: a trunk `0`, then 8 to 11 more digits with spaces, dots, dashes or slashes between them. */
const PHONE_NATIONAL = /(?<!\w)(?<!\d[.,])0\d(?:[\s./-]?\d){8,11}(?!\d)/g;

/** Replaces emails and phone numbers (Spanish, international and national forms) in text an advertiser wrote with `[redacted]`, so contact details never reach the model. */
export function redactContacts(text: string): string {
  return text.replace(EMAIL, REDACTED).replace(PHONE_INTL, REDACTED).replace(PHONE_ES, REDACTED).replace(PHONE_NATIONAL, REDACTED);
}
