import { defineTool, z } from "@pontix/core/adapter";
import { currentDate } from "../dates.js";
import { currentContract, selectSupply } from "../supplies.js";
import type { DatadisSession } from "../session.js";

export const getContractInput = z.object({
  cups: z.string().trim().min(1).optional().describe("The supply's cups from datadis_list_supplies; optional when the account has one supply"),
});

export const getContractTool = defineTool<DatadisSession, typeof getContractInput>({
  name: "get_contract",
  description:
    "The contracts of one supply, newest first, the one in force marked current: contracted power in kW per period (P1, P2, ...), the marketer (the company that bills), " +
    "the access tariff and time discrimination when Datadis gives them, and the start and end dates (endDate is null while open-ended). " +
    "It says nothing about prices or invoices. Data comes from Datadis and is the account holder's own.",
  descriptions: {
    es:
      "Los contratos de un suministro, el más reciente primero y el vigente marcado como current: potencia contratada en kW por periodo (P1, P2, ...), la comercializadora, " +
      "la tarifa de acceso y la discriminación horaria si Datadis las da, y las fechas de inicio y fin (endDate es null si sigue abierto). " +
      "No dice nada de precios ni facturas. Los datos vienen de Datadis y son del titular de la cuenta.",
  },
  input: getContractInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const supply = await selectSupply(session, input.cups);
    const contracts = await session.contracts(supply);
    const current = currentContract(contracts, currentDate());
    return {
      cups: supply.cups,
      contracts: [...contracts]
        .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))
        .map((contract) => ({ ...contract, current: contract === current })),
    };
  },
});
