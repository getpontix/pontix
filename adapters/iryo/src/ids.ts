/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "iryo";

/** The site, whose pages the connector opens in a real browser. Declared in the manifest too. */
export const SITE = "https://iryo.eu";

/** The API the site's own pages call, reached from a page of `SITE` as a cross-origin fetch. Declared in the manifest too. */
export const API = "https://api.iryo.eu";

/** The page every call opens first, and where the owner passes the human check. */
export const HOME = `${SITE}/es/home`;

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: iryo (iryo.eu), as shown to a visitor without an account";
