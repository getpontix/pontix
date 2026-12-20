import { categoryLabel, esc } from "../format.js";
import type { Strings } from "../i18n.js";

/**
 * The category chips shared by the connector catalog and the MCP server catalog.
 *
 * One rendering, so both pages keep the same counts, the same "All" chip and the
 * same `aria-pressed` group; only the attribute a click handler binds to differs,
 * because each page owns its own chosen category.
 */

/**
 * The chosen category, unless it has since left the list (an uninstall, a
 * refreshed registry): a pressed chip that does not exist would filter
 * everything out with nothing to un-press, so it reads as All.
 */
export function activeCategory(all: readonly string[], chosen: string | null): string | null {
  return chosen !== null && all.includes(chosen) ? chosen : null;
}

/**
 * Counts follow the search but not the chosen category: a chip that shows how
 * many a click would leave is only true if the other chips do not move with it.
 * The chips themselves come from every entry, so one does not vanish mid-search.
 * A category with no entry at all has no chip.
 *
 * `all` and `searched` hold one category per entry; `attribute` is the data
 * attribute the page's click handler selects chips by.
 */
export function categoryChips(
  all: readonly string[],
  searched: readonly string[],
  active: string | null,
  t: Strings,
  attribute: string,
): string {
  const counts = new Map<string, number>();
  for (const category of searched) counts.set(category, (counts.get(category) ?? 0) + 1);
  const present = [...new Set(all)].sort((a, b) => a.localeCompare(b));

  const chip = (value: string | null, label: string, count: number): string =>
    `<button type="button" class="cchip" ${attribute}="${value === null ? "" : esc(value)}" ` +
    `aria-pressed="${active === value}">${esc(label)}<span class="n">${count}</span></button>`;

  return (
    `<div class="cchips" role="group" aria-label="${esc(t.catalogFilterBy)}">` +
    chip(null, t.catalogAll, searched.length) +
    present.map((category) => chip(category, categoryLabel(t, category), counts.get(category) ?? 0)).join("") +
    `</div>`
  );
}
