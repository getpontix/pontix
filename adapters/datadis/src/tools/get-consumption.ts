import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { summarise } from "../aggregate.js";
import { describeCoverage } from "../coverage.js";
import { ADAPTER_ID } from "../mappers.js";
import { monthInput, resolveRange } from "../range.js";
import type { DatadisSession } from "../session.js";
import type { HourRecord } from "../shapes.js";
import { selectSupply } from "../supplies.js";

export const getConsumptionInput = z.object({
  cups: z.string().trim().min(1).optional().describe("The supply's cups from datadis_list_supplies; optional when the account has one supply"),
  from: monthInput.optional().describe("First month, YYYY-MM. Default: the month before `to`"),
  to: monthInput.optional().describe("Last month, YYYY-MM. Default: the current month"),
  granularity: z
    .enum(["month", "day", "hour"])
    .default("day")
    .describe("How to group the readings: month, day (default) or hour. Hour covers one month at most"),
});

export const getConsumptionTool = defineTool<DatadisSession, typeof getConsumptionInput>({
  name: "get_consumption",
  description:
    "Electricity consumption of one supply over a range of months (default: last month and this one), summed by month, day or hour (default day), in kWh. " +
    "Returns the total, how many hourly readings were real meter reads and how many were estimated, one row per period, and (for month and day) the average use " +
    "in each hour of the day, with the busiest hour, so questions about when the electricity is used can be answered. " +
    "Months with no data are listed in monthsWithoutData. coverage gives the first and last day with readings, missingDays (days up to lastDay with no reading at all) and incompleteDays (days with fewer hours than that day has): " +
    "ALWAYS tell the user about these gaps before comparing totals between periods, because a month with holes understates its use. Days after lastDay are not published yet (about two days), not missing. " +
    "A range is at most 24 months and no older than about two years; hour granularity covers one month. " +
    "Datadis limits each identical query to about once a day, so repeat calls are answered from memory. Times are local Spanish time. The data is the account holder's own.",
  descriptions: {
    es:
      "Consumo eléctrico de un suministro en un rango de meses (por defecto el mes pasado y este), sumado por mes, día u hora (por defecto día), en kWh. " +
      "Devuelve el total, cuántas lecturas horarias fueron reales del contador y cuántas estimadas, una fila por periodo y (por mes y día) el consumo medio " +
      "en cada hora del día con la hora de más consumo, para poder contestar a cuándo se gasta más. " +
      "Los meses sin datos salen en monthsWithoutData. coverage da el primer y último día con lecturas, missingDays (días hasta lastDay sin ninguna lectura) e incompleteDays (días con menos horas de las que tiene ese día): " +
      "avisa SIEMPRE al usuario de estos huecos antes de comparar totales entre periodos, porque un mes con huecos subestima el consumo. Los días posteriores a lastDay aún no están publicados (unos dos días), no faltan. " +
      "Un rango son 24 meses como máximo y no más antiguo de unos dos años; por hora solo cabe un mes. " +
      "Datadis limita cada consulta idéntica a una al día, así que las repeticiones se responden de memoria. Las horas son hora local de España. Los datos son del titular de la cuenta.",
  },
  input: getConsumptionInput,
  readOnly: true,
  cacheTtlMs: 3_600_000,
  async execute(session, input) {
    // Checked before anything is sent: every query is limited to about one a day.
    const range = resolveRange(input.from, input.to);
    if (input.granularity === "hour" && range.months.length > 1) {
      throw new PontixError(
        "invalid_input",
        `Hourly rows are limited to one month (up to about 744 rows); ${range.from} to ${range.to} is ${range.months.length}. Use granularity "day", or ask for a single month.`,
        { adapterId: ADAPTER_ID },
      );
    }

    const supply = await selectSupply(session, input.cups);
    const records: HourRecord[] = [];
    const monthsWithoutData: string[] = [];
    for (const month of range.months) {
      const rows = await session.consumption(supply, month);
      if (rows.length === 0) monthsWithoutData.push(month);
      records.push(...rows);
    }

    const summary = summarise(records, input.granularity);
    return {
      cups: supply.cups,
      from: range.from,
      to: range.to,
      granularity: input.granularity,
      unit: "kWh",
      timezone: "Europe/Madrid",
      totals: summary.totals,
      periods: summary.periods,
      ...(input.granularity === "hour" ? {} : { byHourOfDay: summary.byHourOfDay, busiestHour: summary.busiestHour }),
      monthsWithoutData,
      coverage: describeCoverage(records, `${range.from}-01`),
    };
  },
});
