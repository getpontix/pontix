import { describe, expect, it } from "vitest";
import { ACCOUNTS_FIXTURE, TV_ID, BONUSES_FIXTURE, INVOICES_FIXTURE, PRODUCTS_FIXTURE, USAGE_FIXTURE } from "./__fixtures__/masmovil.js";
import { isPdf, parseAccounts, parseBonuses, parseInvoices, parseProducts, parseUsage } from "./parse.js";

describe("parseAccounts", () => {
  it("reads accounts with their lines and nothing about the customer", () => {
    const accounts = parseAccounts(ACCOUNTS_FIXTURE);
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toEqual({
      accountId: "1001",
      contractType: "CONVERGENT",
      billingPeriod: { start: "2026-12-01", end: "2026-12-31" },
      nextBillingDate: "2027-01-01",
      lines: [
        { subscriptionId: "2001", phoneNumber: "600000001", type: "MOBILE", connectionType: "POSTPAID", status: "ACTIVE" },
        { subscriptionId: "2002", phoneNumber: "910000002", type: "LANDLINE", connectionType: "FIBER", status: "ACTIVE" },
        { subscriptionId: "2004", phoneNumber: null, type: "INTERNET", connectionType: "FIBER", status: "ACTIVE" },
        { subscriptionId: TV_ID, phoneNumber: null, type: "TV", connectionType: "FIBER", status: "ACTIVE" },
      ],
    });
    expect(JSON.stringify(accounts)).not.toContain("u-1");
    expect(JSON.stringify(accounts)).not.toContain("c-1");
  });

  it("turns missing optional fields into null and a missing subscription list into no lines", () => {
    expect(parseAccounts({ accounts: [{ accountId: 7 }] })).toEqual([{ accountId: "7", contractType: null, billingPeriod: null, nextBillingDate: null, lines: [] }]);
  });

  it("throws upstream_changed when the shape is different, or an id could break a URL path", () => {
    expect(() => parseAccounts({ nope: [] })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseAccounts({ accounts: [{ contractType: "X" }] })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseAccounts({ accounts: [{ accountId: "1/../2" }] })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseUsage", () => {
  it("reads a limited allowance from its summary, with the shared consumption", () => {
    expect(parseUsage(USAGE_FIXTURE).data).toEqual([
      {
        product: "INTERNET 50GB",
        kind: "DATA",
        unit: "MB",
        consumed: 6456.16,
        remaining: 39405.72,
        included: 51200,
        unlimited: false,
        expiresAt: "2026-12-21",
        shared: true,
        sharedConsumed: 5338.12,
      },
    ]);
  });

  it("keeps what an unlimited allowance consumed and leaves its size and remainder null", () => {
    expect(parseUsage(USAGE_FIXTURE).calls[0]).toEqual({
      product: "LLAMADAS",
      kind: "CALL",
      unit: "seconds",
      consumed: 1734,
      remaining: null,
      included: null,
      unlimited: true,
      expiresAt: null,
      shared: null,
      sharedConsumed: null,
    });
  });

  it("still reads an unlimited allowance said in words or by a negative amount", () => {
    const usage = parseUsage({ data: [{ summary: { consumed: { amountInMegaBytes: 1 }, remaining: "UNLIMITED" } }], calls: [{ summary: { included: { amountInSeconds: -1 } } }] });
    expect(usage.data[0]).toMatchObject({ unlimited: true, remaining: null, consumed: 1 });
    expect(usage.calls[0]).toMatchObject({ unlimited: true, included: null });
  });

  it("accepts an answer with only some of the lists, with SMS in units, and rejects one with none", () => {
    const usage = parseUsage({ sms: [{ productName: "SMS", type: "SMS", summary: { consumed: { amountInUnits: 3 } } }] });
    expect(usage.sms[0]).toMatchObject({ unit: "sms", consumed: 3, remaining: null, unlimited: false, sharedConsumed: null });
    expect(() => parseUsage({ message: "gone" })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseUsage(null)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseProducts and parseBonuses", () => {
  it("reads the tariff as a clean allowance and drops the details that carry the phone number", () => {
    const [product] = parseProducts(PRODUCTS_FIXTURE);
    expect(product).toEqual({
      id: "P1",
      name: "TARIFA MÁS 50GB",
      productType: "MOBILE",
      status: "UNKNOWN",
      activationDate: "2026-11-22T00:00:00",
      expirationDate: null,
      daysToReset: 7,
      dataMB: 51200,
      dataUnlimited: false,
      voiceSeconds: null,
      voiceUnlimited: true,
      sharesData: false,
    });
    expect(JSON.stringify(product)).not.toContain("600000001");
    expect(() => parseProducts({})).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("reads data, voice and fixed add-ons with their allowance and price, naming the price by what it is", () => {
    const { bonuses, voiceBonuses, fixedBonuses } = parseBonuses(BONUSES_FIXTURE);
    expect(bonuses[0]).toEqual({
      id: "B1",
      description: "BONO 3GB",
      bonusType: "ONETIME",
      status: "INACTIVE",
      unlimited: false,
      deactivatable: false,
      unit: "MB",
      included: 3200,
      consumed: 200,
      remaining: 3000,
      price: { amountBeforeTax: 4.96, taxRate: 21, taxAmount: 1.04, total: 6, currency: "EUR", formattedTotal: "6,00 €" },
    });
    expect(voiceBonuses[0]).toMatchObject({ id: "V1", unit: "seconds", unlimited: true, included: null, price: null, deactivatable: true });
    expect(fixedBonuses[0]).toMatchObject({ id: "F1", unit: "seconds", included: 6000, consumed: null });
    expect(() => parseBonuses({ other: 1 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseInvoices", () => {
  it("reads the invoices with their amounts and counts the entries without a number", () => {
    const { invoices, skipped } = parseInvoices(INVOICES_FIXTURE);
    expect(skipped).toBe(1);
    expect(invoices).toEqual([
      {
        invoiceNumber: "MC123456789",
        invoiceDate: "2026-12-01",
        period: { start: "2026-11-01", end: "2026-11-30" },
        payDate: "2026-12-05",
        status: "PAID",
        currency: "EUR",
        amountBeforeTax: 62.3,
        taxRate: 21,
        taxAmount: 13.1,
        total: 75.4,
        formattedTotal: "75,40 €",
      },
    ]);
  });

  it("names MásMóvil's grossAmount as the amount before tax and its netAmount as the total", () => {
    // Observed live: 62.3 + 13.1 tax = 75.4, printed "75,40 €". The API's own words say the opposite of what they mean.
    const [invoice] = parseInvoices(INVOICES_FIXTURE).invoices;
    expect((invoice?.amountBeforeTax ?? 0) + (invoice?.taxAmount ?? 0)).toBeCloseTo(invoice?.total ?? 0, 2);
    expect(invoice).not.toHaveProperty("grossAmount");
    expect(invoice).not.toHaveProperty("netAmount");
  });

  it("reads amounts that come as numeric strings, and null for the rest", () => {
    const { invoices } = parseInvoices({ invoicesSummaries: [{ invoiceNumber: "AB12", invoiceBillingAmount: { grossAmount: "10.5", netAmount: "x" } }] });
    expect(invoices[0]).toMatchObject({ amountBeforeTax: 10.5, total: null, period: null, currency: null });
  });

  it("throws upstream_changed when there is no list", () => {
    expect(() => parseInvoices({ invoices: [] })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("isPdf", () => {
  it("accepts only bytes that start with the PDF signature", () => {
    expect(isPdf(new TextEncoder().encode("%PDF-1.7 rest"))).toBe(true);
    expect(isPdf(new TextEncoder().encode('{"error":"x"}'))).toBe(false);
    expect(isPdf(new TextEncoder().encode("%PDF"))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });
});
