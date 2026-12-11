import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION } from "../ids.js";
import type { AlsaSession } from "../session.js";
import { searchFields, toSearch } from "./search-journeys.js";

export const getFarePackagesInput = z.object({
  ...searchFields,
  journeyIndex: z.number().int().min(0).max(500).describe("The index of the journey, from alsa_search_journeys for the same stations and date"),
});

export const getFarePackagesTool = defineTool<AlsaSession, typeof getFarePackagesInput>({
  name: "get_fare_packages",
  description:
    "The fare packages (extras such as free changes, seat choice or luggage) ALSA offers for one journey: id, name, price in euros, the usual price, " +
    "whether it is recommended and enabled, what it includes and its conditions. Give the same stations, date and passengers as the alsa_search_journeys call, " +
    "and the journeyIndex it returned: the site keeps one search per session, so it is run again first, together with the journey list. " +
    "Needs no account, but runs inside a real browser that must be configured. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Los paquetes de tarifa (extras como cambios gratis, elección de asiento o equipaje) que ALSA ofrece para un viaje: id, nombre, precio en euros, precio habitual, " +
      "si es recomendado y está activo, qué incluye y sus condiciones. Da las mismas estaciones, fecha y pasajeros que la llamada a alsa_search_journeys " +
      "y el journeyIndex que devolvió: la web guarda una sola búsqueda por sesión, así que se repite primero. " +
      "No necesita cuenta, pero se ejecuta en un navegador real que debe estar configurado. " +
      "Datos: ALSA (alsa.es), tal como los ve un visitante sin cuenta.",
  },
  input: getFarePackagesInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const packages = await session.farePackages(toSearch(input), input.journeyIndex);
    return { attribution: ATTRIBUTION, journeyIndex: input.journeyIndex, total: packages.length, packages };
  },
});
