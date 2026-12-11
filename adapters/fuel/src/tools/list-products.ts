import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION } from "../shapes.js";
import type { FuelSession } from "../session.js";

export const listProductsInput = z.object({});

export const listProductsTool = defineTool<FuelSession, typeof listProductsInput>({
  name: "list_products",
  description:
    "List the fuels Spanish stations report prices for: id, name and short code (GOA is diesel, G95E5 is 95 petrol, G98E5 is 98 petrol, GLP is autogas). " +
    "Any of the id, the code or the name works as the product of fuel_search_stations. Needs no account. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lista los combustibles de los que las gasolineras españolas comunican precio: id, nombre y código corto (GOA es diésel, G95E5 gasolina 95, G98E5 gasolina 98, GLP autogas). " +
      "Sirven el id, el código o el nombre como producto de fuel_search_stations. No necesita cuenta. " +
      "Datos: Ministerio para la Transición Ecológica y el Reto Demográfico, datos abiertos (datos.gob.es).",
  },
  input: listProductsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session) {
    const products = await session.products();
    return { attribution: ATTRIBUTION, total: products.length, products };
  },
});
