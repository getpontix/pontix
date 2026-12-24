import { defineTool, z } from "@pontix/core/adapter";
import { API_ID, ENERGY_ATTRIBUTION, ENERGY_ATTRIBUTION_ES, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getEnergyConsumptionInput = z.object({
  supplyId: z.string().trim().regex(API_ID, "The electricity supply id exactly as masmovil_get_energy shows it").optional().describe("One electricity supply's id from masmovil_get_energy. Left out: every electricity supply"),
});

export const getEnergyConsumptionTool = defineTool<MasmovilSession, typeof getEnergyConsumptionInput>({
  name: "get_energy_consumption",
  description:
    "Read this month's electricity consumption, in kWh, of one supply or of every electricity supply when no supplyId is given: per supply its supplyId, code and consumption " +
    "(month, monthLabel, daysInMonth, totalKWh so far and days[]: day, weekday, kWh and accuracy, the portal's flag for how that day's figure was obtained). " +
    "A value the portal did not give is null. Gas consumption is not offered. " +
    NEEDS_SESSION_EN +
    ENERGY_ATTRIBUTION,
  descriptions: {
    es:
      "Lee el consumo eléctrico de este mes, en kWh, de un suministro o de todos los de electricidad si no se indica supplyId: de cada uno, su supplyId, code y consumption " +
      "(month, monthLabel, daysInMonth, totalKWh hasta hoy y days[]: day, weekday, kWh y accuracy, la marca del portal sobre cómo se obtuvo la cifra de ese día). " +
      "Un valor que el portal no da es null. El consumo de gas no se ofrece. " +
      NEEDS_SESSION_ES +
      ENERGY_ATTRIBUTION_ES,
  },
  input: getEnergyConsumptionInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const supplies = await session.energyConsumption(input.supplyId);
    return { attribution: ENERGY_ATTRIBUTION, total: supplies.length, supplies };
  },
});
