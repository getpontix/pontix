/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "fotocasa";

/** The site whose public pages the connector reads over plain HTTP. */
export const SITE = "https://www.fotocasa.es";

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: Fotocasa (fotocasa.es), as shown to a visitor without an account";

/** Listings a results page holds. The site sends a few more now and then (a sponsored card), so this is for paging, not for counting. */
export const PAGE_SIZE = 30;
