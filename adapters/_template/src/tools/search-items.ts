import { applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { searchPage, type SearchPage } from "../shapes.js";
import type { TemplateSession } from "../session.js";

/**
 * One tool per file, holding everything that is only about this tool: its input
 * schema, its descriptions, the transform nobody else uses, and `execute`.
 *
 * A tool is the unit somebody adds, so it is the unit a file holds. A transform
 * two tools share moves to `shapes.ts`.
 */
export const searchItemsInput = z.object({
  query: z.string().min(1).describe("Free-text search terms"),
  limit: z.number().int().min(1).max(50).default(20).describe("Maximum results to return"),
});

/** Mapped through the definitions, then validated against what we promise. */
export function toSearchPage(payload: unknown): SearchPage {
  return searchPage.parse(applyMapper(MAPPERS, "searchPage", payload, ADAPTER_ID));
}

export const searchItems = defineTool<TemplateSession, typeof searchItemsInput>({
  name: "search_items",
  description: "EXAMPLE — search items in the service catalog.",
  // The same sentence per locale, for the control panel. The English
  // `description` above stays the model's contract and is never translated.
  descriptions: { es: "EJEMPLO — busca artículos en el catálogo del servicio." },
  input: searchItemsInput,
  readOnly: true,
  cacheTtlMs: 60_000,
  async execute(session, input) {
    const payload = await session.http.requestJson<unknown>("/v1/search", {
      query: { q: input.query, limit: input.limit },
    });
    // Mapping here is what turns a silent upstream change into a clear error:
    // a required field that stopped arriving becomes `upstream_changed`, with
    // the keys it did receive and never a value.
    return toSearchPage(payload);
  },
});
