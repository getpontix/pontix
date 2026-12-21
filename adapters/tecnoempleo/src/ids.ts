/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "tecnoempleo";

/** The site whose public pages the connector reads over plain HTTP. */
export const SITE = "https://www.tecnoempleo.com";

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: Tecnoempleo (tecnoempleo.com), as shown to a visitor without an account";

/** Offers a results page holds. */
export const PAGE_SIZE = 30;
