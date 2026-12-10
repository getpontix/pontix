import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "../ids.js";
import type { LupaSession } from "../session.js";
import { toProductDetail } from "../shapes.js";

export const getProductInput = z.object({
  id: z.number().int().positive().describe("Product id returned by lupa_search_products (its `id`)"),
});

export const getProductTool = defineTool<LupaSession, typeof getProductInput>({
  name: "get_product",
  description:
    "Fetch one Lupa product by id (from lupa_search_products): name, image, nutrition facts as printed on the label " +
    "(for example 'grasas(20GR)'), ingredients, storage conditions, the producer, alcohol content, distinctive labels " +
    "and safety precautions. A product's label fields may be empty. There is no price. Needs no account.",
  descriptions: {
    es:
      "Obtiene un producto de Lupa por id (el de lupa_search_products): nombre, imagen, información nutricional tal como figura en la etiqueta " +
      "(por ejemplo 'grasas(20GR)'), ingredientes, condiciones de conservación, el productor, graduación alcohólica, distintivos " +
      "y precauciones de seguridad. Los campos de etiqueta de un producto pueden venir vacíos. No hay precio. No necesita cuenta.",
  },
  input: getProductInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const data = await session.data("getProductDetail", { id: input.id });
    if (data === null || data === undefined || (Array.isArray(data) && data.length === 0)) {
      throw new PontixError("invalid_input", `Lupa has no product with id ${input.id}.`, { adapterId: ADAPTER_ID });
    }
    return toProductDetail(data);
  },
});
