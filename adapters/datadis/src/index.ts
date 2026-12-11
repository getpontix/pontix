import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type DatadisSession } from "./session.js";
import { getConsumptionTool } from "./tools/get-consumption.js";
import { getContractTool } from "./tools/get-contract.js";
import { getMaxPowerTool } from "./tools/get-max-power.js";
import { listSuppliesTool } from "./tools/list-supplies.js";

/**
 * Datadis connector: your own household electricity data.
 *
 * Datadis is the platform the Spanish electricity distributors (i-DE,
 * e-distribución, UFD and the rest) publish the meter readings of every supply
 * on, whatever company bills it. This connector signs in with the account
 * holder's own NIF and password and reads, read-only, the supply points, the
 * contract, the hourly consumption and the maximum power.
 *
 * The field names come from open-source clients and are not yet confirmed
 * against a live account, so `verifiedAt` is absent on purpose.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<DatadisSession>({
  id: ADAPTER_ID,
  displayName: "Datadis",
  homepage: "https://datadis.es",
  sourceKind: "official_api",
  category: "utility",
  country: "ES",
  credentials: {
    fields: [
      {
        name: "nif",
        env: "PONTIX_DATADIS_NIF",
        description: "NIF or NIE of your own Datadis account (the holder of the supply)",
        secret: true,
        required: true,
      },
      {
        name: "password",
        env: "PONTIX_DATADIS_PASSWORD",
        description: "Password of your own Datadis account",
        secret: true,
        required: true,
      },
      {
        name: "baseUrl",
        env: "PONTIX_DATADIS_BASE_URL",
        description:
          "Override the Datadis base URL. Testing only — it decides which host your NIF and password are sent to.",
        secret: false,
        required: false,
        testOnly: true,
      },
    ],
  },
  tools: [listSuppliesTool, getContractTool, getConsumptionTool, getMaxPowerTool],
  createSession,
});
