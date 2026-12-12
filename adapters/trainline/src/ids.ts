/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "trainline";

/** The site, whose pages the connector opens in a real browser and whose own API it calls from them. Declared in the manifest too. */
export const SITE = "https://www.thetrainline.com";

/** The page every call opens first, and where the owner passes the human check. */
export const HOME = `${SITE}/es`;

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: Trainline (thetrainline.com), as shown to a visitor without an account";
