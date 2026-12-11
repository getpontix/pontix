import { z } from "@pontix/core/adapter";

/**
 * Normalised shapes. They are ours, not Datadis's: a mapper may change where a
 * value is read from, never what a tool promises.
 */

export const supply = z.object({
  cups: z.string(),
  address: z.string().nullable(),
  postalCode: z.string().nullable(),
  municipality: z.string().nullable(),
  province: z.string().nullable(),
  distributor: z.string().nullable(),
  /** Datadis's own code for the distributor; every other query needs it. */
  distributorCode: z.string(),
  /** 1 to 5, the meter's point type; every consumption query needs it. */
  pointType: z.string(),
  validFrom: z.string().nullable(),
  /** Null while the supply is still open-ended. */
  validTo: z.string().nullable(),
});
export const supplyList = z.object({ supplies: z.array(supply) });
export type Supply = z.infer<typeof supply>;

export const rawContract = z.object({
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  marketer: z.string().nullable(),
  accessFare: z.string().nullable(),
  tariffCode: z.string().nullable(),
  timeDiscrimination: z.string().nullable(),
  tension: z.string().nullable(),
});
export const rawContractList = z.object({ contracts: z.array(rawContract) });

export interface Contract {
  /** ISO date. */
  readonly startDate: string | null;
  /** ISO date; null while the contract is open-ended. */
  readonly endDate: string | null;
  readonly marketer: string | null;
  readonly accessFare: string | null;
  readonly tariffCode: string | null;
  readonly timeDiscrimination: string | null;
  readonly tension: string | null;
  /** Contracted power in kW, in period order (P1, P2, ...). */
  readonly contractedPowerKw: readonly number[];
}

export const rawConsumption = z.object({
  rows: z.array(
    z.object({
      date: z.string(),
      time: z.string(),
      kwh: z.number().nullable(),
      method: z.string().nullable(),
    }),
  ),
});

/** One hour of consumption, in the meter's local time. */
export interface HourRecord {
  /** ISO date. */
  readonly date: string;
  /**
   * The hour that STARTS at this point, 0 to 23. Datadis labels it by the hour that ends.
   * 24 only on a 25-hour day (autumn clock change), for its extra hour.
   */
  readonly hour: number;
  readonly kwh: number;
  /** True when the distributor read it from the meter; false for an estimate. */
  readonly real: boolean;
  /** True for the second reading Datadis gives under one label, on a 25-hour day. */
  readonly repeated?: true;
}

export const rawMaxPower = z.object({
  rows: z.array(
    z.object({
      date: z.string(),
      time: z.string().nullable(),
      maxPowerKw: z.number().nullable(),
      period: z.string().nullable(),
    }),
  ),
});

export interface MaxPowerRecord {
  /** ISO date. */
  readonly date: string;
  /** `HH:MM`, when the maximum happened; null when Datadis did not say. */
  readonly time: string | null;
  readonly maxPowerKw: number;
  readonly period: string | null;
}
