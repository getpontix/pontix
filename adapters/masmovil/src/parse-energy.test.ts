import { describe, expect, it } from "vitest";
import { ENERGY_CONSUMPTION_FIXTURE, ENERGY_CONTRACTS_FIXTURE, ENERGY_INVOICE_FIXTURE, ENERGY_PRICE_LIST_FIXTURE, EXCHANGE_FIXTURE, MAGIC_LINK_FIXTURE } from "./__fixtures__/masmovil.js";
import { parseAccessToken, parseEnergyConsumption, parseEnergyContracts, parseEnergyInvoice, parseEnergyPriceList, parseMagicLink } from "./parse-energy.js";

const changed = expect.objectContaining({ code: "upstream_changed" });

describe("parseEnergyContracts", () => {
  it("reads the address and both supplies, and nothing else", () => {
    const [contract] = parseEnergyContracts(ENERGY_CONTRACTS_FIXTURE);
    expect(contract).toEqual({
      contractId: "c-900",
      address: "Calle Falsa 1, 2B",
      town: "Villaejemplo",
      postalCode: "00000",
      province: "Ejemplolandia",
      electricity: { id: "e-501", code: "ES0000000000000001XX", state: "ACTIVE", productType: "ELECTRICITY_FIXED" },
      gas: { id: "g-601", code: "ES0000000000000002YY", state: "ACTIVE", productType: "GAS_FIXED" },
    });
    expect(JSON.stringify(contract)).not.toContain("example.invalid");
  });

  it("allows a contract with no gas, and refuses an id that could break a path or a different shape", () => {
    const { gas: _gas, ...electricityOnly } = ENERGY_CONTRACTS_FIXTURE[0] as Record<string, unknown>;
    expect(parseEnergyContracts([electricityOnly])[0]?.gas).toBeNull();
    expect(() => parseEnergyContracts({ nope: [] })).toThrowError(changed);
    expect(() => parseEnergyContracts([{ ...electricityOnly, electricity: { id: "../x" } }])).toThrowError(changed);
  });
});

describe("price list, invoice, consumption", () => {
  it("reads the price list with its telco discount", () => {
    expect(parseEnergyPriceList(ENERGY_PRICE_LIST_FIXTURE)).toEqual({ code: "PL-1", name: "Tarifa Ejemplo", kind: "FIXED", hasTelcoDiscount: true, telcoDiscountAmount: 5 });
    expect(() => parseEnergyPriceList("x")).toThrowError(changed);
  });

  it("reads the last invoice, with null for what is missing", () => {
    expect(parseEnergyInvoice(ENERGY_INVOICE_FIXTURE)).toEqual({ totalAmount: 41.5, period: "NOVEMBER", startDate: "2026-11-01", endDate: "2026-11-30", paymentState: "PAID" });
    expect(parseEnergyInvoice({})).toEqual({ totalAmount: null, period: null, startDate: null, endDate: null, paymentState: null });
  });

  it("reads the daily consumption in kWh", () => {
    expect(parseEnergyConsumption(ENERGY_CONSUMPTION_FIXTURE)).toEqual({
      month: "2026-12",
      monthLabel: "December",
      daysInMonth: 31,
      totalKWh: 12.5,
      days: [
        { day: 1, weekday: "Tue", kWh: 7.25, accuracy: "REAL" },
        { day: 2, weekday: "Wed", kWh: 5.25, accuracy: "ESTIMATED" },
      ],
    });
    expect(() => parseEnergyConsumption({ month: "2026-12" })).toThrowError(changed);
  });
});

describe("the sign-in answers", () => {
  it("takes the token parameter of the magic link, and refuses a value that is not such a link", () => {
    expect(parseMagicLink({ value: "https://auth.example.test/v1/abc?token=t-1&x=2" })).toBe("t-1");
    for (const value of ["plain-token", "http://auth.example.test/v1/abc?token=t", "https://auth.example.test/v1/abc", "https://auth.example.test/v1/abc?token="]) {
      expect(() => parseMagicLink({ value }), value).toThrowError(changed);
    }
  });

  it("reads only the magic link and the access token", () => {
    expect(parseMagicLink(MAGIC_LINK_FIXTURE)).toBe("magic-link-secret-1");
    expect(parseAccessToken(EXCHANGE_FIXTURE)).toBe("energy-access-secret-2");
    expect(() => parseMagicLink({})).toThrowError(changed);
    expect(() => parseAccessToken({ authToken: "x" })).toThrowError(changed);
  });
});
