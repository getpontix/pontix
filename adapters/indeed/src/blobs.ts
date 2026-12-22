/**
 * The two JSON documents an Indeed page assigns in inline scripts. They are read as text, never evaluated: a
 * scanner finds where the object ends (it knows strings and escapes, so a brace inside an offer's text does not
 * confuse it) and `JSON.parse` reads it. Nothing here throws.
 */

/** `window.mosaic.providerData["mosaic-provider-jobcards"]=`: the search results. */
export const JOB_CARDS = /window\.mosaic\.providerData\["mosaic-provider-jobcards"\]\s*=\s*/;

/** `window._initialData=`: the page's totals and, when the URL has `vjk`, the offer it opened. */
export const INITIAL_DATA = /window\._initialData\s*=\s*/;

/** The index one past the `}` that closes the object starting at `start` (which must be a `{`), or -1 when the text ends first. */
function objectEnd(text: string, start: number): number {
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
    else if (char === 0x7b) depth++; // {
    else if (char === 0x7d && --depth === 0) return index + 1; // }
  }
  return -1;
}

/** The object a script assigns right after `marker`, or undefined when the marker is missing, the value is not an object or the JSON does not parse. */
export function extractAssignedJson(html: string, marker: RegExp): unknown {
  const found = marker.exec(html);
  if (found === null) return undefined;
  const start = found.index + found[0].length;
  if (html[start] !== "{") return undefined;
  const end = objectEnd(html, start);
  if (end === -1) return undefined;
  try {
    return JSON.parse(html.slice(start, end)) as unknown;
  } catch {
    return undefined;
  }
}
