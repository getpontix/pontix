import { applyMapper, defineTool, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { product, searchResult, type SearchResult } from "../shapes.js";
import type { MercadonaSession } from "../session.js";

export const searchProductsInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("What to look for, as typed in the store's search box, e.g. `leche entera`."),
  limit: z.number().int().min(1).max(50).default(10).describe("How many products to return, best match first."),
});

/**
 * Maps the raw search answer, keeping the first `limit` products.
 *
 * The answer is large (hundreds of KB with details, photos and nutrition); the
 * mapper reads only the fields kept, so nothing else reaches the model.
 */
export function toSearchResult(payload: unknown, limit: number): SearchResult {
  const mapped = applyMapper(MAPPERS, "searchPage", payload, ADAPTER_ID);
  const rows = Array.isArray(mapped["hits"]) ? (mapped["hits"] as Record<string, unknown>[]) : [];

  const products = rows.slice(0, limit).map((row) =>
    product.parse({
      id: row["id"],
      name: row["name"],
      packaging: row["packaging"],
      unitPrice: row["unitPrice"],
      referencePrice: row["referencePrice"],
      referenceFormat: row["referenceFormat"],
      unitName: row["unitName"],
      isBulk: row["isBulk"] === true,
      // Both conditions, as the store applies them: shown, and not marked
      // unavailable from some date on.
      available: row["published"] === true && row["unavailableFrom"] !== true,
      thumbnail: row["thumbnail"],
      url: row["url"],
    }),
  );
  const total = typeof mapped["total"] === "number" ? Math.trunc(mapped["total"]) : rows.length;
  return searchResult.parse({ total, products });
}

export const searchProducts = defineTool<MercadonaSession, typeof searchProductsInput>({
  name: "search_products",
  description:
    "Search the Mercadona catalog for the warehouse your account is served from. Returns, per product, its id, name, " +
    "packaging, unit price in euros, price per reference unit (litre, kilo), whether it is sold by weight, and " +
    "whether it is available, plus the total number of matches. Use the id with mercadona_add_to_cart.",
  descriptions: {
    es:
      "Busca en el catálogo de Mercadona del almacén que sirve a tu cuenta. Devuelve, por producto, su identificador, " +
      "nombre, formato, precio unitario en euros, precio por unidad de referencia (litro, kilo), si se vende a granel " +
      "y si está disponible, además del número total de resultados. Usa el identificador con mercadona_add_to_cart.",
  },
  input: searchProductsInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const wh = await session.warehouse();
    const payload = await session.searchHttp.requestJson<unknown>("/search", {
      method: "POST",
      // A search only reads, so sending it again changes nothing.
      safeToRepeat: true,
      body: { query: input.query, wh, lang: "es" },
    });
    return toSearchResult(payload, input.limit);
  },
});
