/**
 * Fixtures for the Datadis connector.
 *
 * SHAPED FROM OPEN-SOURCE CLIENTS, NOT CAPTURED LIVE. The envelopes and key
 * names follow python-edata (v2 routes) and MrMarble/datadis; the values are
 * invented (a made-up CUPS, a made-up address). Replace them with a scrubbed
 * `pontix capture datadis` once an account has run one.
 */

export const CUPS = "ES0000000000000000AB0F";
export const DISTRIBUTOR_CODE = "2";

/** `get-supplies-v2`. */
export const SUPPLIES = {
  supplies: [
    {
      address: "CALLE EJEMPLO 1 2 A",
      cups: CUPS,
      postalCode: "28001",
      province: "Madrid",
      municipality: "MADRID",
      distributor: "UFD DISTRIBUCION ELECTRICIDAD",
      validDateFrom: "2019/05/03",
      validDateTo: "",
      pointType: 5,
      distributorCode: DISTRIBUTOR_CODE,
    },
  ],
};

/** A second supply, for the account that has two. */
export const OTHER_SUPPLY = {
  address: "AVENIDA OTRA 9",
  cups: "ES0000000000000000CD0F",
  postalCode: "46001",
  province: "Valencia",
  municipality: "VALENCIA",
  distributor: "I-DE REDES ELECTRICAS INTELIGENTES",
  validDateFrom: "2015/01/20",
  validDateTo: "2023/03/31",
  pointType: 5,
  distributorCode: "8",
};

/** `get-contract-detail-v2`: a closed contract and the current one. */
export const CONTRACTS = {
  contract: [
    {
      distributor: "UFD DISTRIBUCION ELECTRICIDAD",
      marketer: "COMERCIALIZADORA ANTIGUA SA",
      tension: "B",
      accessFare: "2.0TD",
      province: "Madrid",
      municipality: "MADRID",
      postalCode: "28001",
      contractedPowerkW: [3.45, 3.45],
      timeDiscrimination: "",
      modePowerControl: "1",
      startDate: "2019/05/03",
      endDate: "2024/02/29",
      codeFare: "2.0TD",
    },
    {
      distributor: "UFD DISTRIBUCION ELECTRICIDAD",
      marketer: "COMERCIALIZADORA ACTUAL SL",
      tension: "B",
      accessFare: "2.0TD",
      province: "Madrid",
      municipality: "MADRID",
      postalCode: "28001",
      contractedPowerkW: [4.6, 4.6],
      timeDiscrimination: "",
      modePowerControl: "1",
      startDate: "2024/03/01",
      endDate: "",
      codeFare: "2.0TD",
    },
  ],
};

export interface CurveRow {
  date: string;
  time: string;
  consumptionKWh: number;
  obtainMethod: string;
  surplusEnergyKWh?: number;
}

/** What the fixture household uses in the hour that STARTS at `hour`: a morning and an evening peak. */
export function usage(hour: number): number {
  if (hour >= 20 && hour <= 22) return 1.5;
  if (hour >= 7 && hour <= 9) return 0.8;
  return 0.25;
}

/** One day of `timeCurve`, labelled the way Datadis does: `01:00` to `24:00`, each naming the hour that ENDS. */
export function day(date: string, method: (hour: number) => string = () => "Real"): CurveRow[] {
  return Array.from({ length: 24 }, (_, hour) => ({
    date,
    time: `${String(hour + 1).padStart(2, "0")}:00`,
    consumptionKWh: usage(hour),
    obtainMethod: method(hour),
    surplusEnergyKWh: 0,
  }));
}

/** The distributor's spurious `00:00` row on a day that is already complete. */
export function glitch(date: string): CurveRow {
  return { date, time: "00:00", consumptionKWh: 9.999, obtainMethod: "Real", surplusEnergyKWh: 0 };
}

/** Every day totals 11.4 kWh: 3 x 1.5 + 3 x 0.8 + 18 x 0.25. */
export const DAY_KWH = 11.4;

/** `get-consumption-data-v2` for 2026/11: two complete days (the first with the glitch, the second partly estimated). */
export const CONSUMPTION_NOVEMBER = {
  timeCurve: [
    ...day("2026/11/01"),
    glitch("2026/11/01"),
    ...day("2026/11/02", (hour) => (hour >= 20 ? "Estimada" : "Real")),
  ],
};

/** `get-consumption-data-v2` for 2026/10: one day. */
export const CONSUMPTION_OCTOBER = { timeCurve: day("2026/10/31") };

/** `get-max-power-v2` for 2026/11. */
export const MAX_POWER_NOVEMBER = {
  maxPower: [
    { date: "2026/11/12", time: "21:15", maxPower: 4.2, period: "PUNTA" },
    { date: "2026/11/03", time: "08:30", maxPower: 2.9, period: "VALLE" },
  ],
};
