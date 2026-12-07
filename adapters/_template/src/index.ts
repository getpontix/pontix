import { defineAdapter } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";
import { createSession, type TemplateSession } from "./session.js";
import { searchItems } from "./tools/search-items.js";

/**
 * Copy this folder to `adapters/<service>` and replace every EXAMPLE marker.
 * Read docs/adapter-guide.md before you start.
 *
 * This file is the manifest and nothing else — what the connector is, what it
 * needs, and what it offers. Everything else has its own place:
 *
 *   mappers.json      where each field is read from. Data, correctable
 *                     without a release, and what `pontix capture` collapses.
 *   src/mappers.ts    the id, and the definitions loaded off disk.
 *   src/shapes.ts     what the tools promise. Code, not data.
 *   src/session.ts    what a tool is handed, and how it is built.
 *   src/auth.ts       the AuthFlow, when the service issues a token.
 *   src/tools/        one file per tool.
 */
export default defineAdapter<TemplateSession>({
  id: ADAPTER_ID,
  displayName: "EXAMPLE Service",
  homepage: "https://example.com",
  // Set this honestly: it tells a reader how fragile the connector is, and the
  // control panel shows it beside the connector's name.
  sourceKind: "official_api",
  category: "other",
  // Add `verifiedAt: "YYYY-MM-DD"` once a capture run against a real account
  // has confirmed the field names. Absent means nobody has, which is the truth
  // worth telling until then.
  credentials: {
    fields: [
      {
        name: "apiKey",
        // EXAMPLE: PONTIX_<SERVICE>_<FIELD>.
        env: "PONTIX_TEMPLATE_API_KEY",
        description: "API key issued by the service",
        secret: true,
        required: true,
      },
    ],
  },
  tools: [searchItems],
  createSession,
});
