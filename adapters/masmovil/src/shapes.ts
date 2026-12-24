/** A date range as the API words it, read as plain strings (the API's own format, not reinterpreted). */
export interface Period {
  readonly start: string | null;
  readonly end: string | null;
}

export interface Line {
  readonly subscriptionId: string;
  readonly phoneNumber: string | null;
  readonly type: string | null;
  readonly connectionType: string | null;
  readonly status: string | null;
}

export interface Account {
  readonly accountId: string;
  readonly contractType: string | null;
  readonly billingPeriod: Period | null;
  readonly nextBillingDate: string | null;
  readonly lines: readonly Line[];
}

/** One allowance (a data bucket, a call bundle, the SMS). Numbers are in `unit`; null means the API did not say. */
export interface Meter {
  /** What the allowance is called ("INTERNET 50GB"). */
  readonly product: string | null;
  /** The API's `type`: DATA, CALL, LANDLINE_TO_LANDLINE... */
  readonly kind: string | null;
  readonly unit: "MB" | "seconds" | "sms";
  readonly consumed: number | null;
  readonly remaining: number | null;
  readonly included: number | null;
  /** The API says there is no cap. Then `remaining` and `included` are null and `consumed` is still what was used. */
  readonly unlimited: boolean;
  readonly expiresAt: string | null;
  readonly shared: boolean | null;
  /** Data used by the lines sharing this allowance, in MB. Data only. */
  readonly sharedConsumed: number | null;
}

export interface Usage {
  readonly data: readonly Meter[];
  readonly calls: readonly Meter[];
  readonly sms: readonly Meter[];
}

export interface Product {
  readonly id: string | null;
  readonly name: string | null;
  readonly productType: string | null;
  readonly status: string | null;
  readonly activationDate: string | null;
  readonly expirationDate: string | null;
  readonly daysToReset: number | null;
  /** Data included, in MB; null when unlimited or not stated. */
  readonly dataMB: number | null;
  readonly dataUnlimited: boolean;
  /** Voice included, in seconds; null when unlimited or not stated. */
  readonly voiceSeconds: number | null;
  readonly voiceUnlimited: boolean;
  readonly sharesData: boolean | null;
}

/** A price as MásMóvil words it, renamed so nobody reads "gross" as the total: see `money` in parse.ts. */
export interface Money {
  readonly amountBeforeTax: number | null;
  readonly taxRate: number | null;
  readonly taxAmount: number | null;
  readonly total: number | null;
  readonly currency: string | null;
  /** The total as the site prints it ("6,00 €"). */
  readonly formattedTotal: string | null;
}

export interface Bonus {
  readonly id: string | null;
  readonly description: string | null;
  readonly bonusType: string | null;
  readonly status: string | null;
  readonly unlimited: boolean;
  readonly deactivatable: boolean | null;
  /** The allowance in `unit`: MB for data add-ons, seconds for voice and fixed ones. */
  readonly unit: "MB" | "seconds";
  readonly included: number | null;
  readonly consumed: number | null;
  readonly remaining: number | null;
  readonly price: Money | null;
}

export interface Plan {
  readonly products: readonly Product[];
  readonly bonuses: readonly Bonus[];
  readonly voiceBonuses: readonly Bonus[];
  readonly fixedBonuses: readonly Bonus[];
}

export interface Invoice {
  readonly invoiceNumber: string;
  readonly invoiceDate: string | null;
  readonly period: Period | null;
  readonly payDate: string | null;
  readonly status: string | null;
  readonly currency: string | null;
  readonly amountBeforeTax: number | null;
  readonly taxRate: number | null;
  readonly taxAmount: number | null;
  readonly total: number | null;
  /** The total as the site prints it ("42,10 €"). */
  readonly formattedTotal: string | null;
}

export interface InvoiceList {
  readonly invoices: readonly Invoice[];
  /** Entries without an invoice number, left out rather than guessed at. */
  readonly skipped: number;
}

/** A supply's tariff, as the energy portal words it. `telcoDiscountAmount` is in euros. */
export interface EnergyPriceList {
  readonly code: string | null;
  readonly name: string | null;
  readonly kind: string | null;
  readonly hasTelcoDiscount: boolean | null;
  readonly telcoDiscountAmount: number | null;
}

/** The last invoice of one supply. Amounts are in euros; dates are the portal's own strings. */
export interface EnergyInvoice {
  readonly totalAmount: number | null;
  readonly period: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly paymentState: string | null;
}

/** One electricity or gas supply of a contract. */
export interface EnergySupply {
  /** The id the energy portal uses in its paths; `get_energy_consumption` takes it back as `supplyId`. */
  readonly id: string;
  readonly code: string | null;
  readonly state: string | null;
  readonly productType: string | null;
}

export interface EnergyContract {
  readonly contractId: string;
  readonly address: string | null;
  readonly town: string | null;
  readonly postalCode: string | null;
  readonly province: string | null;
  readonly electricity: EnergySupply | null;
  readonly gas: EnergySupply | null;
}

/** A supply with what is read for it. A part that failed on its own is null and named in `error`. */
export type EnergySupplyDetail = EnergySupply & {
  readonly priceList: EnergyPriceList | null;
  readonly lastInvoice: EnergyInvoice | null;
  readonly error?: string;
};

export interface EnergyContractDetail extends Omit<EnergyContract, "electricity" | "gas"> {
  readonly electricity: EnergySupplyDetail | null;
  readonly gas: EnergySupplyDetail | null;
}

export interface EnergyDay {
  readonly day: number | null;
  readonly weekday: string | null;
  readonly kWh: number | null;
  /** The portal's flag for how the day's figure was obtained (measured, estimated...), as given. */
  readonly accuracy: string | null;
}

export interface EnergyConsumption {
  /** The month as the portal words it ("2026-12" or similar), as given. */
  readonly month: string | null;
  readonly monthLabel: string | null;
  readonly daysInMonth: number | null;
  /** kWh so far this month. */
  readonly totalKWh: number | null;
  readonly days: readonly EnergyDay[];
}
