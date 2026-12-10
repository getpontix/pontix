/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "renfe";

/** The licence line every result carries: CC BY 4.0 asks for attribution. */
export const ATTRIBUTION = "Data: Renfe (CC BY 4.0)";

/** The line fare results carry: prices come from the sales site, not from the open data. */
export const FARES_ATTRIBUTION = "Data: Renfe sales site (venta.renfe.com), one adult, one way, as shown to a visitor without an account";
