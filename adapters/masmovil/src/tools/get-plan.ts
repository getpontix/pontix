import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, INPUT_ID, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getPlanInput = z.object({
  subscriptionId: z.string().trim().regex(INPUT_ID, "Digits only: the subscriptionId from masmovil_list_lines").optional().describe("One line's subscriptionId from masmovil_list_lines. Left out: every line of every account"),
});

export const getPlanTool = defineTool<MasmovilSession, typeof getPlanInput>({
  name: "get_plan",
  description:
    "Read the plan of one line, or of every line when no subscriptionId is given: its products (name, type, status, activation and expiry dates, days to reset, " +
    "and the data, voice and shared-data allowance the product specifies) and its active add-ons (bonuses: description, type, consumption, price, status; " +
    "voice add-ons apart). A value the API did not give is null. With every line, a line that fails carries an error while the others still answer. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lee el plan de una línea, o de todas si no se indica subscriptionId: sus productos (nombre, tipo, estado, fechas de activación y caducidad, días hasta el reinicio " +
      "y la bolsa de datos, voz y datos compartidos que especifica el producto) y sus extras activos (bonos: descripción, tipo, consumo, precio, estado; " +
      "los de voz aparte). Un valor que la API no da es null. Con todas las líneas, una que falla lleva un error y las demás responden igualmente. " +
      NEEDS_SESSION_ES +
      ATTRIBUTION_ES,
  },
  input: getPlanInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const lines = await session.plan(input.subscriptionId);
    return { attribution: ATTRIBUTION, total: lines.length, lines };
  },
});
