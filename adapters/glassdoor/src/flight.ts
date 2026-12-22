/**
 * The data of a Glassdoor page, which is a Next.js page: instead of one JSON blob, the page pushes strings into
 * `self.__next_f` that, joined, make the "flight": rows written one after another.
 *
 * - `<hexid>:<json>` followed by a newline: a row of data (or, for the many rows that are not data, of scripts and styles).
 * - `<hexid>:T<hexlen>,<text>`: a text row. `hexlen` is the length of the text in UTF-8 bytes, and nothing separates
 *   the text from the next row, so the text is cut by length, not by newline.
 *
 * Other rows can refer to a text row by `"$<hexid>"` (a long job description is one). Everything is read as text, never
 * evaluated, and nothing here throws.
 */

/** The flight, split in what a caller searches (`json`) and the text rows by id (`chunks`). */
export interface Flight {
  /** Every JSON row of the flight, without ids, one per line. Text rows are not in it, so a word written in a description is never mistaken for data. */
  json: string;
  /** Text rows by their hexadecimal id. */
  chunks: ReadonlyMap<string, string>;
}

const PUSH = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

const NEWLINE = 0x0a;
const COLON = 0x3a;
const COMMA = 0x2c;
const T = 0x54;

const isHex = (byte: number): boolean => (byte >= 0x30 && byte <= 0x39) || (byte >= 0x61 && byte <= 0x66);

/** The strings the page pushes (`[1, "..."]`), decoded and joined in order. */
function joinedPushes(html: string): string {
  let joined = "";
  for (const found of html.matchAll(PUSH)) {
    try {
      const piece = JSON.parse(found[1] as string) as unknown;
      if (typeof piece === "string") joined += piece;
    } catch {
      // a string that is not valid JSON is not a push the site wrote; skip it
    }
  }
  return joined;
}

export function readFlight(html: string): Flight {
  const bytes = encoder.encode(joinedPushes(html));
  const rows: string[] = [];
  const chunks = new Map<string, string>();
  let position = 0;
  while (position < bytes.length) {
    let cursor = position;
    while (cursor < bytes.length && isHex(bytes[cursor] as number)) cursor++;
    const hasId = cursor > position && bytes[cursor] === COLON;
    if (!hasId) {
      // not a row of the flight (a stray fragment): skip to the next line
      const newline = bytes.indexOf(NEWLINE, position);
      position = newline === -1 ? bytes.length : newline + 1;
      continue;
    }
    const id = decoder.decode(bytes.subarray(position, cursor));
    const body = cursor + 1;
    if (bytes[body] === T) {
      let digits = body + 1;
      while (digits < bytes.length && isHex(bytes[digits] as number)) digits++;
      if (digits > body + 1 && bytes[digits] === COMMA) {
        const start = digits + 1;
        const end = start + Number.parseInt(decoder.decode(bytes.subarray(body + 1, digits)), 16);
        if (end > bytes.length) break; // the text is cut short: nothing after it can be placed
        chunks.set(id, decoder.decode(bytes.subarray(start, end)));
        position = end;
        continue;
      }
    }
    const newline = bytes.indexOf(NEWLINE, body);
    const end = newline === -1 ? bytes.length : newline;
    rows.push(decoder.decode(bytes.subarray(body, end)));
    position = end + 1;
  }
  return { json: rows.join("\n"), chunks };
}
