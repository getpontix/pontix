import { describe, expect, it } from "vitest";
import { PRODUCTS } from "./__fixtures__/payloads.js";
import { toProducts } from "./parse.js";
import { resolveProduct, unitOf } from "./products.js";

const products = toProducts(PRODUCTS);
const abbreviation = (query: string) => resolveProduct(products, query).abbreviation;

describe("resolveProduct", () => {
  it("takes an id, a code in any case, or the full name", () => {
    expect(abbreviation("4")).toBe("GOA");
    expect(abbreviation("goa")).toBe("GOA");
    expect(abbreviation("G95E5")).toBe("G95E5");
    expect(abbreviation("Gasóleo A habitual")).toBe("GOA");
    expect(abbreviation("gasoleo premium")).toBe("GOA+");
  });

  it("keeps a code with a plus distinct from the plain one", () => {
    expect(abbreviation("GOA+")).toBe("GOA+");
    expect(abbreviation("G95E5+")).toBe("G95E5+");
  });

  it("takes the words people use", () => {
    expect(abbreviation("diesel")).toBe("GOA");
    expect(abbreviation("Gasoil")).toBe("GOA");
    expect(abbreviation("gasolina 95")).toBe("G95E5");
    expect(abbreviation("95")).toBe("G95E5");
    expect(abbreviation("gasolina 98")).toBe("G98E5");
    expect(abbreviation("autogas")).toBe("GLP");
    expect(abbreviation("hidrógeno")).toBe("H2");
  });

  it("takes a name by one distinctive part when only one product has it", () => {
    expect(abbreviation("e5 premium")).toBe("G95E5+");
  });

  it("refuses an unknown or ambiguous fuel with the choices, as invalid_input", () => {
    expect(() => resolveProduct(products, "uranium")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() => resolveProduct(products, "uranium")).toThrow(/GOA \(Gasóleo A habitual\)/);
    expect(() => resolveProduct(products, "gasolina 95 e")).toThrow(/More than one fuel/);
  });
});

describe("unitOf", () => {
  it("is per kilogram for hydrogen and gas, per litre otherwise", () => {
    expect(unitOf({ id: "22", name: "Hidrógeno", abbreviation: "H2" })).toBe("EUR/kg");
    expect(unitOf({ id: "18", name: "Gas natural comprimido", abbreviation: "GNC" })).toBe("EUR/kg");
    expect(unitOf({ id: "4", name: "Gasóleo A", abbreviation: "GOA" })).toBe("EUR/l");
    expect(unitOf({ id: "99", name: "?", abbreviation: null })).toBe("EUR/l");
  });
});
