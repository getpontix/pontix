import { esc } from "../format.js";

/**
 * The search box and the matching shared by the connector catalog and the MCP
 * server catalog.
 *
 * One box and one rule, so both pages read the same: the same label and input
 * attributes for assistive technology, and the same idea of "contains".
 */

/** Lower case with the accents removed, so "Dependencias" is found by "dependencias" and "búsqueda" by "busqueda". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Whether any of `fields` contains the query, ignoring case and accents. An empty query matches everything. */
export function matchesQuery(fields: readonly string[], query: string): boolean {
  const needle = fold(query.trim());
  if (needle === "") return true;
  return fields.some((field) => fold(field).includes(needle));
}

/**
 * The box itself. It is drawn once per visit and never replaced by a keystroke:
 * swapping the input would drop its focus and caret mid-word, so the page
 * redraws only the results below it.
 */
export function searchBox(id: string, label: string, placeholder: string, value: string): string {
  return (
    `<div class="csearch"><label for="${esc(id)}">${esc(label)}</label>` +
    `<input id="${esc(id)}" type="search" autocomplete="off" spellcheck="false" ` +
    `placeholder="${esc(placeholder)}" value="${esc(value)}"></div>`
  );
}
