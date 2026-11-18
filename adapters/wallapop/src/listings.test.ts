import { describe, expect, it } from "vitest";
import { assertListingId, haversineKm, isoFromMs, readShippingAllowed, redactContacts } from "./listings.js";

describe("haversineKm", () => {
  it("matches a known distance: Madrid to Barcelona is about 505 km in a straight line", () => {
    const km = haversineKm({ latitude: 40.4168, longitude: -3.7038 }, { latitude: 41.3874, longitude: 2.1686 });
    expect(km).toBeGreaterThan(500);
    expect(km).toBeLessThan(510);
  });

  it("is zero for the same point and symmetric otherwise", () => {
    const a = { latitude: 43.3, longitude: -3.7 };
    const b = { latitude: 42.8, longitude: -2.7 };
    expect(haversineKm(a, a)).toBe(0);
    expect(haversineKm(a, b)).toBe(haversineKm(b, a));
  });
});

describe("readShippingAllowed", () => {
  it.each([
    [{ item_is_shippable: true, user_allows_shipping: true }, true],
    [{ item_is_shippable: true, user_allows_shipping: false }, false],
    [{ item_is_shippable: false, user_allows_shipping: true }, false],
    [{ item_is_shippable: true }, null],
    [undefined, null],
  ])("reads %j as %s", (shipping, expected) => {
    expect(readShippingAllowed(shipping)).toBe(expected);
  });
});

describe("isoFromMs", () => {
  it("turns milliseconds into an instant and anything else into null", () => {
    expect(isoFromMs(0)).toBe("1970-01-01T00:00:00.000Z");
    expect(isoFromMs("0")).toBeNull();
    expect(isoFromMs(Number.NaN)).toBeNull();
    expect(isoFromMs(8.64e15 + 1)).toBeNull();
  });
});

describe("assertListingId", () => {
  it("accepts an id as Wallapop writes it and refuses a path", () => {
    expect(() => assertListingId("3zlmv9xw98jx")).not.toThrow();
    expect(() => assertListingId("../users/me")).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });
});

describe("redactContacts", () => {
  it.each([
    ["612345678", "[redacted]"],
    ["llama al 612 34 56 78 ya", "llama al [redacted] ya"],
    ["+34 612-345-678", "[redacted]"],
    ["0034 612.345.678", "[redacted]"],
    ["+34612345678", "[redacted]"],
    ["912 345 678", "[redacted]"],
    ["escribe a juan.perez+wp@example.com ahora", "escribe a [redacted] ahora"],
  ])("redacts %j", (input, expected) => {
    expect(redactContacts(input)).toBe(expected);
  });

  it.each([
    "PS5 con firmware 13.60",
    "Precio 620€, no negociable",
    "Comprada en 2023",
    "Talla 30-32, peso 60 Kg",
    "Ref 12345",
    "Pedido 1234567890123",
    "Sin contacto",
  ])("leaves %j alone", (input) => {
    expect(redactContacts(input)).toBe(input);
  });
});
