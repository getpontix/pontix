/**
 * Reads JSON out of the middle of a larger text. The text is never evaluated: a scanner finds where a value ends (it
 * knows strings and escapes, so a brace inside an offer's text does not confuse it) and `JSON.parse` reads it.
 * Nothing here throws.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** The index one past the bracket that closes the object or array starting at `start`, or -1 when `start` is not an opening bracket or the text ends first. */
export function valueEnd(text: string, start: number): number {
  const open = text.charCodeAt(start);
  if (open !== 0x7b && open !== 0x5b) return -1; // { or [
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text.charCodeAt(index);
    if (inString) {
      if (escaped) escaped = false;
      else if (char === 0x5c) escaped = true; // backslash
      else if (char === 0x22) inString = false; // quote
      continue;
    }
    if (char === 0x22) inString = true;
    else if (char === 0x7b || char === 0x5b) depth++;
    else if ((char === 0x7d || char === 0x5d) && --depth === 0) return index + 1;
  }
  return -1;
}

function parseAt(text: string, start: number): unknown {
  const end = valueEnd(text, start);
  if (end === -1) return undefined;
  try {
    return JSON.parse(text.slice(start, end)) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The object or array written right after `"key":`, the first occurrence that parses (and, when `accept` is given,
 * that it accepts: a key can name an object that holds a member of the same name, as the listings do). Undefined when there is none.
 */
export function jsonValueAfterKey(text: string, key: string, accept: (value: unknown) => boolean = () => true): unknown {
  const needle = `"${key}":`;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    let start = at + needle.length;
    while (text[start] === " ") start++;
    const value = parseAt(text, start);
    if (value !== undefined && accept(value)) return value;
  }
  return undefined;
}

/**
 * The object that holds `key` as one of its own members, given an index inside it (the position of `"key":`). It walks
 * back through the opening braces before `index` and takes the nearest one whose object reaches past `index`, parses
 * and holds the key, so a brace inside a string on the way is only a candidate that fails to parse.
 */
export function enclosingObject(text: string, index: number, key: string): Json | undefined {
  let from = index;
  while (from > 0) {
    const start = text.lastIndexOf("{", from - 1);
    if (start === -1) return undefined;
    from = start;
    if (valueEnd(text, start) > index) {
      const value = parseAt(text, start);
      if (isObject(value) && Object.prototype.hasOwnProperty.call(value, key)) return value;
    }
  }
  return undefined;
}
