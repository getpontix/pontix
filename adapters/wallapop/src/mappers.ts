/**
 * The connector's own name.
 *
 * Here for the same reason as in the built connectors: every drift report and
 * every error needs it, and this is the module that imports nothing from the
 * package — so everything else can read it without a cycle. There is no
 * `mappers.json` yet, because no request has ever been captured. When one is,
 * it goes here, the login included.
 */
export const ADAPTER_ID = "wallapop";
