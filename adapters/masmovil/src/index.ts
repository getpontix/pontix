import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID, API, ENERGY_SITE, SITE } from "./ids.js";
import { createSession, type MasmovilSession } from "./session.js";
import { getEnergyConsumptionTool } from "./tools/get-energy-consumption.js";
import { getEnergyTool } from "./tools/get-energy.js";
import { getInvoicePdfTool } from "./tools/get-invoice-pdf.js";
import { getPlanTool } from "./tools/get-plan.js";
import { getUsageTool } from "./tools/get-usage.js";
import { listInvoicesTool } from "./tools/list-invoices.js";
import { listLinesTool } from "./tools/list-lines.js";

/**
 * MásMóvil connector.
 *
 * Reads, read-only, what the owner sees in their own customer area
 * (yosoymas.masmovil.es): lines, this period's usage, plan and add-ons,
 * invoices and their PDFs. The owner signs in once, by hand, in the Pontix
 * browser (the sign-in has a reCAPTCHA, which nothing here touches). The web app
 * keeps its short-lived token in `localStorage`; the manifest declares where, and
 * the runtime signs this connector's `page.fetch` calls to the API with it. The
 * adapter never sees the token, and when it is gone the call fails with
 * `auth_required`.
 *
 * The "+ Servicios" energy portal (MásMóvil Energía, nuevosservicios.masmovil.es)
 * is a separate app. The site itself hands it the owner's session with a one-time
 * magic link; this connector does the same inside the real browser: it asks the API
 * for the link (signed by the runtime), opens a page of the portal, trades the link
 * for the portal's access token there, and reads the contracts with it. That token
 * stays in memory for one call, is never returned or logged, and is scrubbed from errors.
 *
 * Deliberately not here: the customer record (name, address, email, ID number),
 * any change to the account, and signing in.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<MasmovilSession>({
  id: ADAPTER_ID,
  displayName: "MásMóvil",
  homepage: SITE,
  // The web app's own, undocumented API (a private API), called from inside a real browser
  sourceKind: "private_api",
  category: "telco",
  country: "ES",
  verifiedAt: "2026-12-14",
  credentials: { fields: [] },
  // ENERGY_SITE is deliberately not a `browserAuth` host: the yosoymas token must never reach it.
  // The connector opens a page there and signs in with the site's own one-time magic link.
  browserOrigins: [SITE, API, ENERGY_SITE],
  browserAuth: {
    origin: SITE,
    storage: "localStorage",
    key: "ecare-credentials-store",
    jsonPath: "accessToken",
    expiresPath: "expires_at",
    scheme: "Bearer",
    hosts: [API],
    // The site's sign-in moves this tab to the OAuth host; recognizing it keeps one tab while signing in
    signInOrigins: ["https://auth.masmovil.es"],
  },
  tools: [listLinesTool, getUsageTool, getPlanTool, listInvoicesTool, getInvoicePdfTool, getEnergyTool, getEnergyConsumptionTool],
  createSession,
});
