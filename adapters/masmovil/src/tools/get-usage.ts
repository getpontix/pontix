import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, SUBSCRIPTION_ID, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getUsageInput = z.object({
  subscriptionId: z.string().trim().regex(SUBSCRIPTION_ID, "The subscriptionId exactly as masmovil_list_lines shows it (digits, or a UUID)").optional().describe("One line's subscriptionId from masmovil_list_lines. Left out: every mobile and landline line"),
});

export const getUsageTool = defineTool<MasmovilSession, typeof getUsageInput>({
  name: "get_usage",
  description:
    "Read this billing period's usage for one line, or for every mobile and landline line when no subscriptionId is given " +
    "(MásMóvil reports usage only for those; naming an internet, TV or other line is invalid_input): " +
    "data (unit MB), calls (unit seconds) and SMS, each as a list of allowances with product (its name), kind (DATA, CALL...), consumed, remaining, included, " +
    "whether it is unlimited (then remaining and included are null and consumed is still what was used), when it expires, whether it is shared and, for data, sharedConsumed (MB); " +
    "a value the API did not give is null. With every line, a line that fails carries an error instead of its usage while the others still answer. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lee el consumo del periodo de facturación de una línea, o de todas las líneas móviles y fijas si no se indica subscriptionId " +
      "(MásMóvil solo da consumo de esas; indicar una línea de internet, TV u otra es invalid_input): " +
      "datos (unidad MB), llamadas (unidad segundos) y SMS, cada uno como lista de bolsas con product (su nombre), kind (DATA, CALL...), consumed, remaining, included, " +
      "si es ilimitada (entonces remaining e included son null y consumed sigue siendo lo usado), cuándo caduca, si se comparte y, en datos, sharedConsumed (MB); " +
      "un valor que la API no da es null. Con todas las líneas, una que falla lleva un error en lugar de su consumo y las demás responden igualmente. " +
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
