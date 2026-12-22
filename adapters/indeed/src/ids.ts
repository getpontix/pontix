/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "indeed";

/** The only origin the connector reads. */
export const ORIGIN = "https://es.indeed.com";

/** Offers a results page holds (confirmed live, 2026-12-22). */
export const PAGE_SIZE = 15;

/** The place an offer is opened under: the detail needs a `q` or an `l`, and a country matches every offer. */
export const OFFER_LOCATION = "España";

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: Indeed (es.indeed.com), as shown to a visitor without an account";
