/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "lupa";

/** The loyalty app's API, as the owner's own app calls it. */
export const API_BASE_URL = "https://digitalexposer.konvergence.it/egapi/api/Lupa/";

/**
 * A constant the app sends on every call (`uuid`). It identifies the app, not
 * a person, and the API answers 418 without it.
 */
export const APP_UUID = "29d72370-8452-11e8-99ce-67ec055e0548";

/** The credential field the owner's token is stored in. */
export const TOKEN_FIELD = "token";

/** The credential field an instance id may be stored in. */
export const INSTANCE_FIELD = "instanceId";

/**
 * What a result says about every price that comes from the fresh-food offers.
 * The API rounds them to the whole euro (9,95 EUR comes back as 10), so they
 * are a guide and never what the till charges.
 */
export const APPROX_PRICE_NOTE =
  "Approximate: the Lupa API rounds these prices to the whole euro (9,95 EUR comes back as 10). They are not the exact price at the till.";
