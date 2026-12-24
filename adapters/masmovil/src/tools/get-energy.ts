import { defineTool, z } from "@pontix/core/adapter";
import { ENERGY_ATTRIBUTION, ENERGY_ATTRIBUTION_ES, NEEDS_SESSION_EN, NEEDS_SESSION_ES } from "../ids.js";
import type { MasmovilSession } from "../session.js";

export const getEnergyInput = z.object({});

export const getEnergyTool = defineTool<MasmovilSession, typeof getEnergyInput>({
  name: "get_energy",
  description:
    "Read the electricity and gas contracted through MásMóvil Energía. Per contract: contractId, the supply address (address, town, postalCode, province) and, for electricity and for gas when present, " +
    "the supply's id (use it as supplyId with masmovil_get_energy_consumption), code, state and productType, its priceList (code, name, kind, hasTelcoDiscount, telcoDiscountAmount) " +
    "and its lastInvoice (totalAmount, period, startDate, endDate, paymentState). A value the portal did not give is null; a supply whose price list or invoice failed carries an error while the rest answers. " +
    "Only the last invoice is shown: the full invoice history lives on a separate portal that this connector does not read. " +
    NEEDS_SESSION_EN +
    ENERGY_ATTRIBUTION,
  descriptions: {
    es:
      "Lee la electricidad y el gas contratados con MásMóvil Energía. Por contrato: contractId, la dirección del suministro (address, town, postalCode, province) y, para electricidad y para gas si existe, " +
      "el id del suministro (úsalo como supplyId con masmovil_get_energy_consumption), code, state y productType, su priceList (code, name, kind, hasTelcoDiscount, telcoDiscountAmount) " +
      "y su lastInvoice (totalAmount, period, startDate, endDate, paymentState). Un valor que el portal no da es null; un suministro cuya tarifa o factura falla lleva un error y el resto responde igualmente. " +
      "Solo se muestra la última factura: el historial completo está en otro portal que este conector no lee. " +
      NEEDS_SESSION_ES +
      ENERGY_ATTRIBUTION_ES,
  },
  input: getEnergyInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    const contracts = await session.energy();
    return { attribution: ENERGY_ATTRIBUTION, total: contracts.length, contracts };
  },
});
