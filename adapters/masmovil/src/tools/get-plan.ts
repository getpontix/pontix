import { defineTool, z } from "@pontix/core/adapter";
import { ATTRIBUTION, ATTRIBUTION_ES, SUBSCRIPTION_ID, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getPlanInput = z.object({
  subscriptionId: z.string().trim().regex(SUBSCRIPTION_ID, "The subscriptionId exactly as masmovil_list_lines shows it (digits, or a UUID)").optional().describe("One line's subscriptionId from masmovil_list_lines. Left out: every mobile and landline line"),
});

export const getPlanTool = defineTool<MasmovilSession, typeof getPlanInput>({
  name: "get_plan",
  description:
    "Read the plan of one line, or of every mobile and landline line when no subscriptionId is given (naming an internet, TV or other line is invalid_input): " +
    "its products (name, type, status, activation and expiry dates, days to reset, and the included allowance as dataMB, dataUnlimited, voiceSeconds, voiceUnlimited and sharesData) " +
    "and its add-ons, as bonuses (data), voiceBonuses and fixedBonuses, each with description, type, status, unit, included, consumed, remaining, unlimited and a price " +
    "(amountBeforeTax, taxRate, taxAmount, total, currency, formattedTotal). A value the API did not give is null. With every line, a line that fails carries an error while the others still answer. " +
    NEEDS_SESSION_EN +
    ATTRIBUTION,
  descriptions: {
    es:
      "Lee el plan de una línea, o de todas las líneas móviles y fijas si no se indica subscriptionId (indicar una línea de internet, TV u otra es invalid_input): " +
      "sus productos (nombre, tipo, estado, fechas de activación y caducidad, días hasta el reinicio, y la bolsa incluida como dataMB, dataUnlimited, voiceSeconds, voiceUnlimited y sharesData) " +
      "y sus extras, en bonuses (datos), voiceBonuses y fixedBonuses, cada uno con descripción, tipo, estado, unit, included, consumed, remaining, unlimited y un precio " +
      "(amountBeforeTax, taxRate, taxAmount, total, currency, formattedTotal). Un valor que la API no da es null. Con todas las líneas, una que falla lleva un error y las demás responden igualmente. " +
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
