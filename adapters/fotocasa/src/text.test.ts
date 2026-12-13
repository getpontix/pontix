import { describe, expect, it } from "vitest";
import { redactContacts } from "./text.js";

describe("redactContacts", () => {
  it("replaces Spanish phone numbers however they are written", () => {
    for (const phone of ["612345678", "612 34 56 78", "612-345-678", "+34 612 345 678", "0034612345678", "+34612345678", "912 345 678"]) {
      expect(redactContacts(`Llamar al ${phone} por la tarde`), phone).toBe("Llamar al [redacted] por la tarde");
    }
  });

  it("replaces emails", () => {
    expect(redactContacts("Escribe a ana.ejemplo+casa@example.co.uk ya")).toBe("Escribe a [redacted] ya");
  });

  it("leaves prices, sizes, years and short numbers alone", () => {
    const text = "Alquiler 1.200 €/mes, 85 m2, reformado en 2021, fianza 2400, ref 12345";
    expect(redactContacts(text)).toBe(text);
  });
});
