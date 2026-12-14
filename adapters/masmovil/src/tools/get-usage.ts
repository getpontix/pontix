import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, INPUT_ID, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getUsageInput = z.object({
  subscriptionId: z.string().trim().regex(INPUT_ID, "Digits only: the subscriptionId from masmovil_list_lines").optional().describe("One line's subscriptionId from masmovil_list_lines. Left out: every line of every account"),
});

export const getUsageTool = defineTool<MasmovilSession, typeof getUsageInput>({
  name: "get_usage",
  description:
    "Read this billing period's usage for one line, or for every line when no subscriptionId is given: " +
    "data (unit MB), calls (unit seconds) and SMS, each as a list of allowances with consumed, remaining, included, whether it is unlimited (then remaining and included are null), " +
    "when it expires and whether it is shared; a value the API did not give is null. " +
    "With every line, a line that fails carries an error instead of its usage while the others still answer. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lee el consumo del periodo de facturación de una línea, o de todas si no se indica subscriptionId: " +
      "datos (unidad MB), llamadas (unidad segundos) y SMS, cada uno como lista de bolsas con consumido, restante, incluido, si es ilimitado (entonces restante e incluido son null), " +
      "cuándo caduca y si se comparte; un valor que la API no da es null. " +
      "Con todas las líneas, una que falla lleva un error en lugar de su consumo y las demás responden igualmente. " +
      NEEDS_SESSION_ES +
      ATTRIBUTION_ES,
  },
  input: getUsageInput,
  readOnly: true,
  cacheTtlMs: 60_000,
  async execute(session, input) {
    const lines = await session.usage(input.subscriptionId);
    return { attribution: ATTRIBUTION, total: lines.length, lines };
  },
});
