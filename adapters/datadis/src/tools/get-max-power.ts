import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { currentDate } from "../dates.js";
import { monthInput, resolveRange } from "../range.js";
import type { DatadisSession } from "../session.js";
import type { MaxPowerRecord } from "../shapes.js";
import { currentContract, selectSupply } from "../supplies.js";

/** Never more rows than this go to the model; the highest are kept. */
const MAX_ROWS = 200;

export const getMaxPowerInput = z.object({
  cups: z.string().trim().min(1).optional().describe("The supply's cups from datadis_list_supplies; optional when the account has one supply"),
  from: monthInput.optional().describe("First month, YYYY-MM. Default: the month before `to`"),
  to: monthInput.optional().describe("Last month, YYYY-MM. Default: the current month"),
});

export const getMaxPowerTool = defineTool<DatadisSession, typeof getMaxPowerInput>({
  name: "get_max_power",
  description:
    "The maximum power demand (kW) the supply's meter recorded over a range of months (default: last month and this one): each reading with its date, time and period, " +
    "the highest one overall, and, when the contract is known, how it compares with the contracted power, to see whether the power contracted is close to being exceeded. " +
    "A range is at most 24 months and no older than about two years. Datadis limits each identical query to about once a day. The data is the account holder's own.",
  descriptions: {
    es:
      "La potencia máxima demandada (kW) que registró el contador del suministro en un rango de meses (por defecto el mes pasado y este): cada lectura con fecha, hora y periodo, " +
      "la más alta en total y, si se conoce el contrato, su comparación con la potencia contratada, para ver si se está cerca de superarla. " +
      "Un rango son 24 meses como máximo y no más antiguo de unos dos años. Datadis limita cada consulta idéntica a una al día. Los datos son del titular de la cuenta.",
  },
  input: getMaxPowerInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    const range = resolveRange(input.from, input.to);
    const supply = await selectSupply(session, input.cups);

    const records: MaxPowerRecord[] = [];
    const monthsWithoutData: string[] = [];
    for (const month of range.months) {
      const rows = await session.maxPower(supply, month);
      if (rows.length === 0) monthsWithoutData.push(month);
      records.push(...rows);
    }

    // The comparison is a courtesy: a contract that cannot be read must not cost the readings.
    let contracted: { readonly kw: readonly number[]; readonly startDate: string | null; readonly marketer: string | null } | null = null;
    try {
      const contract = currentContract(await session.contracts(supply), currentDate());
      if (contract !== undefined && contract.contractedPowerKw.length > 0) {
        contracted = { kw: contract.contractedPowerKw, startDate: contract.startDate, marketer: contract.marketer };
      }
    } catch (error) {
      if (!(error instanceof PontixError)) throw error;
    }

    const highest = records.reduce<MaxPowerRecord | null>((best, row) => (best === null || row.maxPowerKw > best.maxPowerKw ? row : best), null);
    const highestContractedKw = contracted === null ? null : Math.max(...contracted.kw);
    const kept =
      records.length > MAX_ROWS
        ? [...records].sort((a, b) => b.maxPowerKw - a.maxPowerKw).slice(0, MAX_ROWS).sort((a, b) => a.date.localeCompare(b.date))
        : records;

    return {
      cups: supply.cups,
      from: range.from,
      to: range.to,
      unit: "kW",
      max: highest,
      comparison:
        highest === null || highestContractedKw === null || contracted === null
          ? null
          : {
              contractedPowerKw: contracted.kw,
              highestContractedKw,
              maxPowerKw: highest.maxPowerKw,
              percentOfHighestContracted: Math.round((highest.maxPowerKw / highestContractedKw) * 1000) / 10,
              exceeded: highest.maxPowerKw > highestContractedKw,
              contract: { startDate: contracted.startDate, marketer: contracted.marketer },
              note: "Compared with the contract in force today; an older one in the range may have had another power.",
            },
      totalRows: records.length,
      truncated: records.length > kept.length,
      rows: kept,
      monthsWithoutData,
    };
  },
});
