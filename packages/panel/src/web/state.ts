import type { Locale } from "./i18n.js";
import { STRINGS, type Strings } from "./i18n.js";
import type { ActivityReport, CatalogEntry, PanelModule, Section } from "./contract.js";

/**
 * Everything the rendered panes read.
 *
 * One object passed to each view rather than module-level variables the views
 * close over: a view that takes its state as an argument can be called from a
 * test with a state a test made up, which is the whole reason this code left
 * the page's template literal.
 */
export interface AppState {
  section: Section;
  locale: Locale;
  /** The CSRF value the session handed back. Null before signing in. */
  token: string | null;
  modules: readonly PanelModule[];
  /** Connectors conduit does not know about — the registry the panel ships. */
  catalog: readonly CatalogEntry[];
  activity: ActivityReport;
  /** Ids the panel has artwork for. */
  icons: readonly string[];
  /** Whether credentials can be written here at all. */
  canStore: boolean;
}

/** Before anything has loaded: enough for every view to render honestly. */
export function emptyState(locale: Locale): AppState {
  return {
    section: "modules",
    locale,
    token: null,
    modules: [],
    catalog: [],
    activity: { reported: false, events: [], drift: [] },
    icons: [],
    canStore: false,
  };
}

/** The dictionary for whatever language the state is in. */
export function stringsFor(state: AppState): Strings {
  return STRINGS[state.locale];
}
