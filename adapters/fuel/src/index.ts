import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type FuelSession } from "./session.js";
import { getStationTool } from "./tools/get-station.js";
import { listProductsTool } from "./tools/list-products.js";
import { searchStationsTool } from "./tools/search-stations.js";

/**
 * Fuel prices connector.
 *
 * Reads the open data the Spanish Ministry for the Ecological Transition
 * publishes: every station must report its prices, and one public, keyless
 * REST service serves them all (also listed on datos.gob.es). Anonymous and
 * read-only. Maritime stations, price history and routes are not offered.
 *
 * This file is the manifest and nothing else. Each tool is a file in `tools/`.
 */
export default defineAdapter<FuelSession>({
  id: ADAPTER_ID,
  displayName: "Gasolineras",
  homepage: "https://geoportalgasolineras.es",
  sourceKind: "official_api",
  category: "transport",
  country: "ES",
  verifiedAt: "2026-12-10",
  credentials: { fields: [] },
  tools: [listProductsTool, searchStationsTool, getStationTool],
  createSession,
});
