import { describe, expect, it } from "vitest";
import { PROVINCES, closestProvinces, normalizeName, provinceId } from "./provinces.js";

describe("the province table", () => {
  it("holds Spain's 50 provinces and 2 autonomous cities, ids 2 to 53, each once", () => {
    expect(PROVINCES).toHaveLength(52);
    expect(PROVINCES.map((p) => p.id)).toEqual(Array.from({ length: 52 }, (_, i) => i + 2));
    expect(new Set(PROVINCES.map((p) => normalizeName(p.label))).size).toBe(52);
  });

  it("has no name that two provinces both claim", () => {
    const seen = new Map<string, number>();
    for (const p of PROVINCES) {
      for (const name of new Set([p.label, ...p.names].map(normalizeName))) {
        expect(seen.get(name) ?? p.id, name).toBe(p.id);
        seen.set(name, p.id);
      }
    }
  });
});

describe("provinceId", () => {
  it.each([
    ["Madrid", 33],
    ["madrid", 33],
    ["  MADRID ", 33],
    ["Cantabria", 13],
    ["A Coruña", 28],
    ["a coruna", 28],
    ["Coruña", 28],
    ["La Coruña", 28],
    ["Vizcaya", 51],
    ["Bizkaia", 51],
    ["Vizcaya/Bizkaia", 51],
    ["Gerona", 19],
    ["Girona", 19],
    ["Lérida", 31],
    ["Lleida", 31],
    ["Orense", 38],
    ["Ourense", 38],
    ["Guipúzcoa", 23],
    ["Gipuzkoa", 23],
    ["Álava", 2],
    ["alava", 2],
    ["Araba", 2],
    ["Baleares", 26],
    ["Illes Balears", 26],
    ["Castellón", 14],
    ["Castelló", 14],
    ["Alicante", 4],
    ["Alacant", 4],
    ["Valencia", 49],
    ["València", 49],
    ["Las Palmas", 20],
    ["Santa Cruz de Tenerife", 46],
    ["Ceuta", 15],
    ["Melilla", 35],
  ])("resolves %j to %d", (name, id) => {
    expect(provinceId(name)).toBe(id);
  });

  it("resolves every label InfoJobs shows", () => {
    for (const p of PROVINCES) expect(provinceId(p.label)).toBe(p.id);
  });

  it("refuses an unknown name and suggests up to three nearby ones", () => {
    expect(() => provinceId("Madriz")).toThrowError(expect.objectContaining({ code: "invalid_input" }));
    expect(() => provinceId("Madriz")).toThrowError(/Closest: Madrid/);
    const suggestions = closestProvinces("Corunya");
    expect(suggestions.length).toBeLessThanOrEqual(3);
    expect(suggestions).toContain("A Coruña");
  });

  it("does not echo a huge input back", () => {
    try {
      provinceId("x".repeat(5000));
    } catch (error) {
      expect((error as Error).message.length).toBeLessThan(200);
    }
  });
});
