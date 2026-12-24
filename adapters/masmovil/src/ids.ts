/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "masmovil";

/** The customer area's web app, where the owner signs in and which keeps the token. Declared in the manifest too. */
export const SITE = "https://yosoymas.masmovil.es";

/** The API the web app calls, reached from a page of `SITE`. Declared in the manifest too. */
export const API = "https://api-masmovil.masmovil.es";

/** The page every call opens first: a signed-in page is what makes the runtime hold a token to sign with. */
export const HOME = `${SITE}/`;

/** The line every result carries: where the data comes from and how it was read. */
export const ATTRIBUTION = "Data: MásMóvil (yosoymas.masmovil.es), from the owner's own signed-in account";

/** What the owner types for an account: digits. */
export const INPUT_ID = /^\d{1,20}$/;

/** A subscription id: digits for mobile and landline lines, a UUID for TV lines. Whatever `list_lines` returns must be accepted back. */
export const SUBSCRIPTION_ID = /^(\d{1,20}|[0-9a-f-]{36})$/;

/** The only line types MásMóvil reports usage and add-ons for; the others (INTERNET, TV, AMAZON_PRIME...) answer HTTP 502. */
export const USAGE_LINE_TYPES: readonly string[] = ["MOBILE", "LANDLINE"];

/** What an id the API handed back may look like before it is put into a URL path. Stricter than "anything". */
export const API_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The invoice number as observed: letters and digits ("MC" and digits). Never a path or a query. */
export const INVOICE_NUMBER = /^[A-Z0-9]{4,32}$/;

/** What every tool says, once, about needing the owner's session. English and Spanish. */
export const NEEDS_SESSION_EN =
  "Needs no stored credential, but the owner must be signed in at yosoymas.masmovil.es in the Pontix browser (the call fails with auth_required until they are) and a real browser must be configured. Read-only. ";
export const NEEDS_SESSION_ES =
  "No necesita credencial guardada, pero el propietario debe haber iniciado sesión en yosoymas.masmovil.es en el navegador de Pontix (hasta entonces la llamada falla con auth_required) y debe haber un navegador real configurado. Solo lectura. ";
export const ATTRIBUTION_ES = "Datos: MásMóvil (yosoymas.masmovil.es), de la cuenta con sesión iniciada del propietario";

/** The energy portal (MásMóvil Energía), embedded in the customer area under "+ Servicios". Declared in the manifest too. */
export const ENERGY_SITE = "https://nuevosservicios.masmovil.es";

/** The page opened on the energy portal: its own origin is where the sign-in exchange and the data calls run, same-origin. */
export const ENERGY_HOME = `${ENERGY_SITE}/app/`;

/** What every energy tool says, once, about where the data comes from. */
export const ENERGY_ATTRIBUTION = "Data: MásMóvil Energía (nuevosservicios.masmovil.es), from the owner's own signed-in account";
export const ENERGY_ATTRIBUTION_ES = "Datos: MásMóvil Energía (nuevosservicios.masmovil.es), de la cuenta con sesión iniciada del propietario";
