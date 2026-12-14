import { PontixError } from "@pontix/core/adapter";
import { ADAPTER_ID, API_ID } from "./ids.js";
import type { Account, Bonus, InvoiceList, Line, Meter, Period, Plain, Plan, Product, Usage } from "./shapes.js";

function changed(what: string): PontixError {
  return new PontixError("upstream_changed", `MásMóvil's ${what} no longer has the shape this connector reads.`, { adapterId: ADAPTER_ID });
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : null);

/** A finite number, from a number or a numeric string; anything else is null. */
function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** An id that is about to become a path segment must be boring; a different shape means the site changed. */
function apiId(value: unknown, what: string): string {
  const id = str(value);
  if (id === null || !API_ID.test(id)) throw changed(what);
  return id;
}

/**
 * Copies a value that is safe to hand on as it is: scalars, and flat lists or
 * objects of scalars, at most two levels deep. Anything deeper is dropped, so
 * an unverified field can never smuggle a whole nested payload into a result.
 */
function plain(value: unknown, depth = 2): Plain {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (depth === 0) return null;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => plain(item, depth - 1));
  if (isObj(value)) {
    const out: Record<string, Plain> = {};
    for (const [key, item] of Object.entries(value).slice(0, 20)) out[key] = plain(item, depth - 1);
    return out;
  }
  return null;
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

function meters(raw: unknown, unit: Meter["unit"], unitKey: string): Meter[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((entry) => {
    const consumed = amount(entry["consumed"], unitKey);
    const remaining = amount(entry["remaining"], unitKey);
    const included = amount(entry["included"], unitKey);
    return {
      unit,
      consumed: consumed.value,
      remaining: remaining.value,
      included: included.value,
      unlimited: remaining.unlimited || included.unlimited,
      expiresAt: str(entry["expirationDate"]),
      shared: typeof entry["isShared"] === "boolean" ? entry["isShared"] : null,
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

function bonuses(raw: unknown): Bonus[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((entry) => ({
    id: str(entry["id"]),
    description: str(entry["description"]),
    bonusType: str(entry["bonusType"]),
    consumption: plain(entry["consumption"]),
    billingPrice: plain(entry["billingPrice"]),
    status: str(entry["status"]),
  }));
}

/** `/tariff-api/subscription/{id}/products`. */
export function parseProducts(raw: unknown): Product[] {
  const list = isObj(raw) ? raw["products"] : undefined;
  if (!Array.isArray(list)) throw changed("plan answer");
  return list.filter(isObj).map((entry) => {
    const specification = isObj(entry["specification"]) ? entry["specification"] : {};
    return {
      id: str(entry["id"]),
      name: str(entry["name"]),
      productType: str(entry["productType"]),
      status: str(entry["status"]),
      activationDate: str(entry["activationDate"]),
      expirationDate: str(entry["expirationDate"]),
      daysToReset: num(entry["daysToReset"]),
      data: plain(specification["data"]),
      voiceAmount: plain(specification["voiceAmount"]),
      shareData: plain(specification["shareData"]),
    };
  });
}

/** `/sales-api/subscriptions/{id}/bonuses`. */
export function parseBonuses(raw: unknown): { bonuses: Bonus[]; voiceBonuses: Bonus[] } {
  if (!isObj(raw) || !(Array.isArray(raw["data"]) || Array.isArray(raw["voice"]))) throw changed("add-on answer");
  return { bonuses: bonuses(raw["data"]), voiceBonuses: bonuses(raw["voice"]) };
}

export function joinPlan(products: readonly Product[], extra: { bonuses: readonly Bonus[]; voiceBonuses: readonly Bonus[] }): Plan {
  return { products, bonuses: extra.bonuses, voiceBonuses: extra.voiceBonuses };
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
    const money = isObj(entry["invoiceBillingAmount"]) ? entry["invoiceBillingAmount"] : {};
    invoices.push({
      invoiceNumber: number,
      invoiceDate: str(entry["invoiceDate"]),
      period: period(entry["billingPeriod"]),
      payDate: str(entry["invoicePayDate"]),
      status: str(entry["invoiceStatus"]),
      currency: str(money["currencyCode"]),
      grossAmount: num(money["grossAmount"]),
      taxRate: num(money["taxRate"]),
      taxAmount: num(money["taxAmount"]),
      netAmount: num(money["netAmount"]),
      formattedTotal: str(money["formattedFinalPrice"]),
    });
  }
  return { invoices, skipped };
}

/** True when the bytes are a PDF: it starts with `%PDF-`. The site labels its PDFs as JSON, so the content type proves nothing. */
export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
}
