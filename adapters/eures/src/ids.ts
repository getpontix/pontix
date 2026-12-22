/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "eures";

/** The portal's host. Only this host is ever requested. */
export const SITE = "https://europa.eu";

/** Where the portal's own JSON API lives (confirmed live, 2026-12-22). */
export const API_BASE = `${SITE}/eures/api/jv-searchengine/public`;

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: EURES (europa.eu/eures), the European job mobility portal, as shown to a visitor without an account";

/** Vacancies a results page holds. The API refuses large pages (50 works, 80 answers nothing). */
export const PAGE_SIZE = 25;

/** The deepest page the search asks for. */
export const MAX_PAGE = 40;

/** The language of a vacancy page when none is asked for. */
export const DEFAULT_LANG = "en";
