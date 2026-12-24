import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, API_ID } from "./ids.js";
import type { Account, Bonus, InvoiceList, Line, Meter, Money, Period, Plan, Product, Usage } from "./shapes.js";

export function changed(what: string): PontixError {
  return new PontixError("upstream_changed", `MásMóvil's ${what} no longer has the shape this connector reads.`, { adapterId: ADAPTER_ID });
}

export type Obj = Record<string, unknown>;

export function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : null);

/** A finite number, from a number or a numeric string; anything else is null. */
export function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** An id that is about to become a path segment must be boring; a different shape means the site changed. */
export function apiId(value: unknown, what: string): string {
  const id = str(value);
  if (id === null || !API_ID.test(id)) throw changed(what);
  return id;
}

function period(raw: unknown): Period | null {
  if (!isObj(raw)) return null;
  const start = str(raw["startDate"]);
  const end = str(raw["endDate"]);
  return start === null && end === null ? null : { start, end };
}

/** `/customers-api/accounts`. Names, address, email and ID number are not on this endpoint and are never read. */
export function parseAccounts(raw: unknown): Account[] {
  const list = isObj(raw) ? raw["accounts"] : undefined;
  if (!Array.isArray(list)) throw changed("account list");
  return list.map((entry) => {
    if (!isObj(entry)) throw changed("account list");
    const subscriptions = Array.isArray(entry["subscriptions"]) ? entry["subscriptions"] : [];
    const lines: Line[] = subscriptions.filter(isObj).map((sub) => ({
      subscriptionId: apiId(sub["id"], "line list"),
      phoneNumber: str(sub["msisdn"]),
      type: str(sub["type"]),
      connectionType: str(sub["connectionType"]),
      status: str(sub["status"]),
    }));
    return {
      accountId: apiId(entry["accountId"], "account list"),
      contractType: str(entry["contractType"]),
      billingPeriod: period(entry["billingPeriod"]),
      nextBillingDate: str(entry["expectedBillingDate"]),
      lines,
    };
  });
}

const UNLIMITED_WORD = /unlimited|ilimitad|infinit/i;

/**
 * One amount of an allowance. The API wraps it in an object keyed by its unit
 * (`amountInMegaBytes`, `amountInSeconds`); an unlimited allowance may come as a
 * word or a negative number, which are reported as `unlimited`, never as a quantity.
 */
function amount(raw: unknown, unitKey: string): { value: number | null; unlimited: boolean } {
  if (typeof raw === "string" && UNLIMITED_WORD.test(raw)) return { value: null, unlimited: true };
  const inner = isObj(raw) ? (raw[unitKey] ?? Object.values(raw).find((candidate) => num(candidate) !== null || (typeof candidate === "string" && UNLIMITED_WORD.test(candidate)))) : raw;
  if (typeof inner === "string" && UNLIMITED_WORD.test(inner)) return { value: null, unlimited: true };
  const value = num(inner);
  if (value !== null && value < 0) return { value: null, unlimited: true };
  return { value, unlimited: false };
}

/** `consumptionType`/`type` words that mean "no cap". */
const isUnlimitedType = (value: unknown): boolean => typeof value === "string" && value.toUpperCase() === "UNLIMITED";

function meters(raw: unknown, unit: Meter["unit"], unitKey: string): Meter[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((entry) => {
    // The numbers sit one level down, in `summary`.
    const summary = isObj(entry["summary"]) ? entry["summary"] : {};
    const consumed = amount(summary["consumed"], unitKey);
    const remaining = amount(summary["remaining"], unitKey);
    const included = amount(summary["included"], unitKey);
    const unlimited = isUnlimitedType(summary["consumptionType"]) || remaining.unlimited || included.unlimited;
    const sharedConsumed = amount(summary["sharedDataConsumed"], "amountInMegaBytes");
    return {
      product: str(entry["productName"]),
      kind: str(entry["type"]),
      unit,
      consumed: consumed.value,
      // An unlimited allowance has nothing left and no size: a number there would be made up.
      remaining: unlimited ? null : remaining.value,
      included: unlimited ? null : included.value,
      unlimited,
      expiresAt: str(summary["expirationDate"]),
      shared: typeof summary["isShared"] === "boolean" ? summary["isShared"] : null,
      sharedConsumed: unit === "MB" ? sharedConsumed.value : null,
    };
  });
}

/** `/consumptions-api/subscriptions/{id}/consumptions`. */
export function parseUsage(raw: unknown): Usage {
  if (!isObj(raw) || !(Array.isArray(raw["data"]) || Array.isArray(raw["calls"]) || Array.isArray(raw["sms"]))) throw changed("usage answer");
  return {
    data: meters(raw["data"], "MB", "amountInMegaBytes"),
    calls: meters(raw["calls"], "seconds", "amountInSeconds"),
    sms: meters(raw["sms"], "sms", "amountInUnits"),
  };
}

/**
 * A price. MásMóvil's names mislead: its `grossAmount` is the amount BEFORE tax
 * and its `netAmount` is the TOTAL (observed: 62.3 + 13.1 tax = 75.4, printed
 * "75,40 €"). They are renamed here so a reader never takes the first for the
 * total, and nothing outside this function uses the API's words.
 */
function money(raw: unknown): Money | null {
  if (!isObj(raw)) return null;
  return {
    amountBeforeTax: num(raw["grossAmount"]),
    taxRate: num(raw["taxRate"]),
    taxAmount: num(raw["taxAmount"]),
    total: num(raw["netAmount"]),
    currency: str(raw["currencyCode"]),
    formattedTotal: str(raw["formattedFinalPrice"]),
  };
}

function bonuses(raw: unknown, unit: Bonus["unit"], unitKey: string): Bonus[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((entry) => {
    const consumption = isObj(entry["consumption"]) ? entry["consumption"] : {};
    const included = amount(consumption["included"], unitKey);
    const remaining = amount(consumption["remaining"], unitKey);
    const unlimited = isUnlimitedType(entry["amountType"]) || included.unlimited || remaining.unlimited;
    const billing = isObj(entry["billingPrice"]) ? entry["billingPrice"] : {};
    return {
      id: str(entry["id"]),
      description: str(entry["description"]),
      bonusType: str(entry["bonusType"]),
      status: str(entry["status"]),
      unlimited,
      deactivatable: typeof entry["deactivatable"] === "boolean" ? entry["deactivatable"] : null,
      unit,
      included: unlimited ? null : included.value,
      consumed: amount(consumption["consumed"], unitKey).value,
      remaining: unlimited ? null : remaining.value,
      // The prorated price is for the first partial period only; the regular one is what the add-on costs.
      price: money(billing["amount"]),
    };
  });
}

/** An allowance in a product's specification: `{ included: {amountIn...}, type: "LIMITED"|"UNLIMITED" }`. */
function specAllowance(raw: unknown, unitKey: string): { amount: number | null; unlimited: boolean } {
  if (!isObj(raw)) return { amount: null, unlimited: false };
  const unlimited = isUnlimitedType(raw["type"]);
  return { amount: unlimited ? null : amount(raw["included"], unitKey).value, unlimited };
}

/** `/tariff-api/subscription/{id}/products`. `details` (it carries the phone number) is not read. */
export function parseProducts(raw: unknown): Product[] {
  const list = isObj(raw) ? raw["products"] : undefined;
  if (!Array.isArray(list)) throw changed("plan answer");
  return list.filter(isObj).map((entry) => {
    const specification = isObj(entry["specification"]) ? entry["specification"] : {};
    const data = specAllowance(specification["data"], "amountInMegaBytes");
    const voice = specAllowance(specification["voiceAmount"], "amountInSeconds");
    return {
      id: str(entry["id"]),
      name: str(entry["name"]),
      productType: str(entry["productType"]),
      status: str(entry["status"]),
      activationDate: str(entry["activationDate"]),
      expirationDate: str(entry["expirationDate"]),
      daysToReset: num(entry["daysToReset"]),
      dataMB: data.amount,
      dataUnlimited: data.unlimited,
      voiceSeconds: voice.amount,
      voiceUnlimited: voice.unlimited,
      sharesData: typeof specification["shareData"] === "boolean" ? specification["shareData"] : null,
    };
  });
}

/** `/sales-api/subscriptions/{id}/bonuses`: `data[]`, `voice[]` and `fixed[]`. */
export function parseBonuses(raw: unknown): { bonuses: Bonus[]; voiceBonuses: Bonus[]; fixedBonuses: Bonus[] } {
  if (!isObj(raw) || !(Array.isArray(raw["data"]) || Array.isArray(raw["voice"]) || Array.isArray(raw["fixed"]))) throw changed("add-on answer");
  return {
    bonuses: bonuses(raw["data"], "MB", "amountInMegaBytes"),
    voiceBonuses: bonuses(raw["voice"], "seconds", "amountInSeconds"),
    fixedBonuses: bonuses(raw["fixed"], "seconds", "amountInSeconds"),
  };
}

export function joinPlan(products: readonly Product[], extra: { bonuses: readonly Bonus[]; voiceBonuses: readonly Bonus[]; fixedBonuses: readonly Bonus[] }): Plan {
  return { products, bonuses: extra.bonuses, voiceBonuses: extra.voiceBonuses, fixedBonuses: extra.fixedBonuses };
}

/** `/billing-api/accounts/{id}/invoices`. */
export function parseInvoices(raw: unknown): InvoiceList {
  const list = isObj(raw) ? raw["invoicesSummaries"] : undefined;
  if (!Array.isArray(list)) throw changed("invoice list");
  let skipped = 0;
  const invoices: InvoiceList["invoices"][number][] = [];
  for (const entry of list) {
    const number = isObj(entry) ? str(entry["invoiceNumber"]) : null;
    if (!isObj(entry) || number === null) {
      skipped += 1;
      continue;
    }
    // Same renaming as for a bonus price: see `money`.
    const price = money(entry["invoiceBillingAmount"]);
    invoices.push({
      invoiceNumber: number,
      invoiceDate: str(entry["invoiceDate"]),
      period: period(entry["billingPeriod"]),
      payDate: str(entry["invoicePayDate"]),
      status: str(entry["invoiceStatus"]),
      currency: price?.currency ?? null,
      amountBeforeTax: price?.amountBeforeTax ?? null,
      taxRate: price?.taxRate ?? null,
      taxAmount: price?.taxAmount ?? null,
      total: price?.total ?? null,
      formattedTotal: price?.formattedTotal ?? null,
    });
  }
  return { invoices, skipped };
}

/** True when the bytes are a PDF: it starts with `%PDF-`. The site labels its PDFs as JSON, so the content type proves nothing. */
export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
}
