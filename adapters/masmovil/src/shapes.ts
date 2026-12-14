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

/** One allowance (a data bucket, the calls, the SMS). Numbers are in `unit`; null means the API did not say. */
export interface Meter {
  readonly unit: "MB" | "seconds" | "sms";
  readonly consumed: number | null;
  readonly remaining: number | null;
  readonly included: number | null;
  /** The API says there is no cap (a word, or a negative amount). Then `remaining` and `included` are not numbers to add up. */
  readonly unlimited: boolean;
  readonly expiresAt: string | null;
  readonly shared: boolean | null;
}

export interface Usage {
  readonly data: readonly Meter[];
  readonly calls: readonly Meter[];
  readonly sms: readonly Meter[];
}

/** A value copied from the API as it came, when it is a scalar or a small flat object of scalars. */
export type Plain = string | number | boolean | null | { readonly [key: string]: Plain } | readonly Plain[];

export interface Product {
  readonly id: string | null;
  readonly name: string | null;
  readonly productType: string | null;
  readonly status: string | null;
  readonly activationDate: string | null;
  readonly expirationDate: string | null;
  readonly daysToReset: number | null;
  readonly data: Plain;
  readonly voiceAmount: Plain;
  readonly shareData: Plain;
}

export interface Bonus {
  readonly id: string | null;
  readonly description: string | null;
  readonly bonusType: string | null;
  readonly consumption: Plain;
  readonly billingPrice: Plain;
  readonly status: string | null;
}

export interface Plan {
  readonly products: readonly Product[];
  readonly bonuses: readonly Bonus[];
  readonly voiceBonuses: readonly Bonus[];
}

export interface Invoice {
  readonly invoiceNumber: string;
  readonly invoiceDate: string | null;
  readonly period: Period | null;
  readonly payDate: string | null;
  readonly status: string | null;
  readonly currency: string | null;
  readonly grossAmount: number | null;
  readonly taxRate: number | null;
  readonly taxAmount: number | null;
  readonly netAmount: number | null;
  /** The total as the site prints it ("42,10 €"). */
  readonly formattedTotal: string | null;
}

export interface InvoiceList {
  readonly invoices: readonly Invoice[];
  /** Entries without an invoice number, left out rather than guessed at. */
  readonly skipped: number;
}
