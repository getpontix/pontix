import { esc } from "../format.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * The sidebar's icons.
 *
 * The panel's own navigation, not any service's mark — `docs/legal.md` has
 * nothing to say about these. Inline because three small paths are cheaper than
 * three requests, and because an icon that fails to load leaves a nav item with
 * no target to click.
 */
const GLYPHS = {
  modules:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="3" y="4" width="18" height="5" rx="1"/><rect x="3" y="15" width="18" height="5" rx="1"/><path d="M7 9v6M17 9v6"/></svg>',
  activity:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13h3.5l2.3-6.5 3.4 12L15 13h6"/></svg>',
  catalog:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14z"/></svg>',
  files:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a1.5 1.5 0 0 1 1.5-1.5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
  mcp:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="1"/><rect x="3" y="14" width="18" height="6" rx="1"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/></svg>',
  connect:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5M15 4v5"/><path d="M7 9h10v3a5 5 0 0 1-10 0z"/><path d="M12 17v3"/></svg>',
} as const;

/**
 * The sidebar, as markup.
 *
 * Returned rather than written into the document, so what it says can be read
 * back without a DOM. Its buttons carry `data-go`; wiring them is the job of
 * whatever put this on the page.
 */
export function navMarkup(state: AppState): string {
  const t = stringsFor(state);
  const added = state.modules.filter((module) => module.enabled);
  const ready = added.filter((module) => module.configured).length;
  const drifted = state.activity.drift.length;

  const items = [
    {
      id: "modules",
      label: t.nav.modules,
      icon: GLYPHS.modules,
      badge: `${ready}/${added.length}`,
      hot: false,
    },
    {
      id: "mcp",
      label: t.nav.mcp,
      icon: GLYPHS.mcp,
      // Only once the pane has been read, like Files: the count is not worth a request of its own.
      badge: state.mcp.list === null ? undefined : String(state.mcp.list.servers.length),
      hot: false,
    },
    {
      id: "activity",
      label: t.nav.activity,
      icon: GLYPHS.activity,
      // The drift count when there is any, because that is the number worth
      // interrupting somebody with. Otherwise how much happened.
      badge: drifted > 0 ? String(drifted) : String(state.activity.events.length),
      hot: drifted > 0,
    },
    {
      id: "catalog",
      label: t.nav.catalog,
      icon: GLYPHS.catalog,
      // Distinct ids: an installed connector is also listed by the catalogue,
      // and the page shows it once, so the count must too.
      badge: String(new Set([...state.modules.map((m) => m.id), ...state.catalog.map((c) => c.id)]).size),
      hot: false,
    },
    {
      id: "files",
      label: t.nav.files,
      icon: GLYPHS.files,
      // Only once the pane has been read: the count is not worth a request of its own.
      badge: state.files === null ? undefined : String(state.files.files.length),
      hot: false,
    },
    // No count: there is nothing to tally about a place you copy a snippet from.
    { id: "connect", label: t.nav.connect, icon: GLYPHS.connect, badge: undefined, hot: false },
  ];

  return items
    .map(
      (item) =>
        `<button data-go="${item.id}" aria-current="${state.section === item.id}">${item.icon}` +
        `<span>${esc(item.label)}</span>` +
        (item.badge === undefined ? "" : `<span class="badge${item.hot ? " hot" : ""}">${esc(item.badge)}</span>`) +
        `</button>`,
    )
    .join("");
}
