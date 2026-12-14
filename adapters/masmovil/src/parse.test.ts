import { describe, expect, it } from "vitest";
import { ACCOUNTS_FIXTURE, BONUSES_FIXTURE, INVOICES_FIXTURE, PRODUCTS_FIXTURE, USAGE_FIXTURE } from "./__fixtures__/masmovil.js";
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
        { subscriptionId: "2002", phoneNumber: "910000002", type: "FIXED", connectionType: "FIBER", status: "ACTIVE" },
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
  it("reads quantities in their unit and marks unlimited ones instead of inventing numbers", () => {
    const usage = parseUsage(USAGE_FIXTURE);
    expect(usage.data[0]).toEqual({ unit: "MB", consumed: 1024.5, remaining: 9215.5, included: 10240, unlimited: false, expiresAt: "2026-12-31T23:59:59Z", shared: false });
    expect(usage.data[1]).toMatchObject({ consumed: 5, remaining: null, included: null, unlimited: true, expiresAt: null, shared: true });
    expect(usage.calls[0]).toMatchObject({ unit: "seconds", consumed: 600, remaining: null, unlimited: true });
    expect(usage.sms).toEqual([]);
  });

  it("accepts an answer with only some of the lists, and rejects one with none", () => {
    expect(parseUsage({ sms: [{ consumed: { amountInUnits: 3 } }] }).sms[0]).toMatchObject({ unit: "sms", consumed: 3, remaining: null, unlimited: false });
    expect(() => parseUsage({ message: "gone" })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => parseUsage(null)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseProducts and parseBonuses", () => {
  it("reads the plan products, keeping the specification values as the API gave them", () => {
    expect(parseProducts(PRODUCTS_FIXTURE)[0]).toEqual({
      id: "P1",
      name: "Tarifa 10 GB",
      productType: "TARIFF",
      status: "ACTIVE",
      activationDate: "2025-01-10",
      expirationDate: null,
      daysToReset: 17,
      data: 10240,
      voiceAmount: "UNLIMITED",
      shareData: false,
    });
    expect(() => parseProducts({})).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("reads add-ons and voice add-ons, with a missing field as null", () => {
    const { bonuses, voiceBonuses } = parseBonuses(BONUSES_FIXTURE);
    expect(bonuses[0]).toEqual({ id: "B1", description: "Bono 5 GB", bonusType: "DATA", consumption: { amountInMegaBytes: 100 }, billingPrice: 3.5, status: "ACTIVE" });
    expect(voiceBonuses[0]).toMatchObject({ id: "V1", consumption: null, billingPrice: null });
    expect(() => parseBonuses({ other: 1 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
  });

  it("does not pass deep nested payloads through", () => {
    const deep = { products: [{ id: "P", specification: { data: { a: { b: { c: 1 } } } } }] };
    expect(parseProducts(deep)[0]?.data).toEqual({ a: { b: null } });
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
        grossAmount: 42.1,
        taxRate: 21,
        taxAmount: 7.31,
        netAmount: 34.79,
        formattedTotal: "42,10 €",
      },
    ]);
  });

  it("reads amounts that come as numeric strings, and null for the rest", () => {
    const { invoices } = parseInvoices({ invoicesSummaries: [{ invoiceNumber: "AB12", invoiceBillingAmount: { grossAmount: "10.5", netAmount: "x" } }] });
    expect(invoices[0]).toMatchObject({ grossAmount: 10.5, netAmount: null, period: null, currency: null });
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
