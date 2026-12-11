/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "alsa";

/** The one origin this connector opens in a real browser. Declared in the manifest too. */
export const SITE = "https://www.alsa.es";

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: ALSA (alsa.es), as shown to a visitor without an account";
