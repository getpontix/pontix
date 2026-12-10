import { defineTool, z } from "@pontix/core/adapter";
import { rows } from "../read.js";
import type { LupaSession } from "../session.js";
import { toProductSummary, type ProductSummary } from "../shapes.js";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

export const searchProductsInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("Part of a product name, in Spanish: 'arroz', 'leche entera', 'aceite oliva'"),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).describe(`Most products to return, at most ${MAX_LIMIT}`),
});

/** The list as Lupa gives it, one row per product, with a product that appears twice kept once. */
export function toProducts(data: unknown, limit: number): { total: number; products: ProductSummary[] } {
  const seen = new Set<number>();
  const products: ProductSummary[] = [];
  for (const row of rows(data, "product search")) {
    const product = toProductSummary(row);
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    products.push(product);
  }
  return { total: products.length, products: products.slice(0, limit) };
}

export const searchProductsTool = defineTool<LupaSession, typeof searchProductsInput>({
  name: "search_products",
  description:
    "Search Lupa supermarket products by name. Returns each product's id, name and image, and the total number of matches. " +
    "There is no price here: the product endpoints carry none. Use lupa_get_product with the id for the label " +
    "(ingredients, nutrition) and lupa_fresh_offers for approximate prices of fresh food on offer in one store. " +
    "Needs no account.",
  descriptions: {
    es:
      "Busca productos de los supermercados Lupa por nombre. Devuelve el id, el nombre y la imagen de cada producto, y el total de coincidencias. " +
      "Aquí no hay precio: los endpoints de producto no lo traen. Usa lupa_get_product con el id para la etiqueta " +
      "(ingredientes, información nutricional) y lupa_fresh_offers para precios aproximados de productos frescos en oferta en una tienda. " +
      "No necesita cuenta.",
  },
  input: searchProductsInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    return toProducts(await session.data("getProductsByName", { name: input.query }), input.limit);
  },
});
