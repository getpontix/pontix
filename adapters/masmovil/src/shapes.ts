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
