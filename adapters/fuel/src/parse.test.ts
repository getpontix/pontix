import { PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { DIESEL_PAYLOAD, FULL_PAYLOAD, PRODUCTS, PROVINCES } from "./__fixtures__/payloads.js";
import { distanceKm, fold, madridToInstant, parseDecimal, readPrices, toFullList, toPriceList, toProducts, toProvinces } from "./parse.js";

describe("the lists", () => {
  it("reads the product list, a bare array with no envelope", () => {
    const products = toProducts(PRODUCTS);
    expect(products).toContainEqual({ id: "4", name: "Gasóleo A habitual", abbreviation: "GOA" });
    expect(products).toHaveLength(PRODUCTS.length);
  });

  it("reads provinces through the misspelled IDPovincia key, and the right spelling too", () => {
    const provinces = toProvinces(PROVINCES);
    expect(provinces).toContainEqual({ id: "39", name: "CANTABRIA" });
    expect(toProvinces([{ IDProvincia: "39", Provincia: "CANTABRIA" }])).toEqual([{ id: "39", name: "CANTABRIA" }]);
  });

  it("calls a product list that changed shape upstream_changed, naming keys and no values", () => {
    expect(() => toProducts({ error: "secret" })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toProducts([{ IDProducto: "1" }])).toThrow(/did not match/);
  });
});

describe("a per-product station list", () => {
  const list = toPriceList(DIESEL_PAYLOAD);

  it("parses decimal commas into numbers, for prices and coordinates", () => {
    const santander = list.stations.find((station) => station.id === "1000");
    expect(santander).toMatchObject({
      brand: "MOEVE",
      address: "AVENIDA VALDECILLA, 10",
      postalCode: "39010",
      municipality: "Santander",
      province: "CANTABRIA",
      provinceId: "39",
      hours: "L-D: 24H",
      latitude: 43.458028,
      longitude: -3.828917,
      saleType: "P",
      price: 1.769,
    });
  });

  it("converts the data timestamp from Madrid time to a UTC instant", () => {
    expect(list.updatedAt).toBe("2026-12-10T17:03:43.000Z");
  });

  it("reads a station without a price as null rather than as zero", () => {
    const payload = { ...DIESEL_PAYLOAD, ListaEESSPrecio: [{ ...DIESEL_PAYLOAD.ListaEESSPrecio[0], PrecioProducto: "" }] };
    expect(toPriceList(payload).stations[0]?.price).toBeNull();
  });

  it("tolerates the misspelled province key on a station", () => {
    const { IDProvincia: _drop, ...rest } = DIESEL_PAYLOAD.ListaEESSPrecio[0] as Record<string, string>;
    const payload = { ...DIESEL_PAYLOAD, ListaEESSPrecio: [{ ...rest, IDPovincia: "39" }] };
    expect(toPriceList(payload).stations[0]?.provinceId).toBe("39");
  });

  it("refuses a result that is not OK as upstream_unavailable", () => {
    const refused = { ...DIESEL_PAYLOAD, ResultadoConsulta: "ERROR" };
    expect(() => toPriceList(refused)).toThrow(PontixError);
    expect(() => toPriceList(refused)).toThrow(expect.objectContaining({ code: "upstream_unavailable" }));
  });

  it("calls an envelope with no ResultadoConsulta, or no rows, upstream_changed", () => {
    const { ResultadoConsulta: _drop, ...noResult } = DIESEL_PAYLOAD;
    expect(() => toPriceList(noResult)).toThrow(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => toPriceList({ Fecha: "x", ResultadoConsulta: "OK" })).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("the full station list", () => {
  const list = toFullList(FULL_PAYLOAD);

  it("keeps every price a station has and drops the empty ones", () => {
    const santander = list.stations.find((station) => station.id === "1000");
    expect(santander?.prices).toEqual([
      { product: "Gasoleo A", price: 1.769 },
      { product: "Gasoleo B", price: 1.625 },
      { product: "Gasoleo Premium", price: 1.874 },
      { product: "Gasolina 95 E5", price: 1.559 },
      { product: "Gasolina 98 E5", price: 1.694 },
    ]);
  });

  it("pairs each station with its own row", () => {
    expect(list.stations.map((station) => station.id)).toEqual(FULL_PAYLOAD.ListaEESSPrecio.map((row) => row.IDEESS));
  });

  it("fails loudly on a row without a station id instead of shifting prices between stations", () => {
    const [first, second] = FULL_PAYLOAD.ListaEESSPrecio;
    const broken = { ...FULL_PAYLOAD, ListaEESSPrecio: [{ ...first, IDEESS: "" }, second] };
    expect(() => toFullList(broken)).toThrow(/did not match the expected shape/);
  });

  it("readPrices ignores columns that are not prices and rows that are not objects", () => {
    expect(readPrices({ "Precio Hidrogeno": "9,5", Municipio: "1,0", "Precio Metanol": "" })).toEqual([{ product: "Hidrogeno", price: 9.5 }]);
    expect(readPrices(null)).toEqual([]);
  });

  it("refuses a result that is not OK", () => {
    expect(() => toFullList({ ...FULL_PAYLOAD, ResultadoConsulta: "KO" })).toThrow(expect.objectContaining({ code: "upstream_unavailable" }));
  });
});

describe("parseDecimal", () => {
  it("reads a decimal comma, a dot, and an empty string as not sold", () => {
    expect(parseDecimal("1,599")).toBe(1.599);
    expect(parseDecimal("1.599")).toBe(1.599);
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal("  ")).toBeNull();
    expect(parseDecimal("n/a")).toBeNull();
  });
});

describe("madridToInstant", () => {
  it("applies the winter offset (UTC+1) and the summer one (UTC+2)", () => {
    expect(madridToInstant("10/12/2026 18:03:43")).toBe("2026-12-10T17:03:43.000Z");
    expect(madridToInstant("15/07/2026 18:03:43")).toBe("2026-07-15T16:03:43.000Z");
  });

  it("handles the day the clocks change", () => {
    expect(madridToInstant("29/03/2026 01:30:00")).toBe("2026-03-29T00:30:00.000Z");
    expect(madridToInstant("29/03/2026 03:30:00")).toBe("2026-03-29T01:30:00.000Z");
    expect(madridToInstant("25/10/2026 04:00:00")).toBe("2026-10-25T03:00:00.000Z");
  });

  it("answers null for anything else", () => {
    expect(madridToInstant(null)).toBeNull();
    expect(madridToInstant("2026-12-10T18:03:43")).toBeNull();
    expect(madridToInstant("")).toBeNull();
  });
});

describe("distanceKm", () => {
  it("is zero for the same point", () => {
    expect(distanceKm(43.46, -3.83, 43.46, -3.83)).toBe(0);
  });

  it("measures Santander to Torrelavega at about 23 km, rounded to 100 m", () => {
    expect(distanceKm(43.4623, -3.81, 43.3495, -4.0486)).toBe(23);
  });

  it("measures Madrid to Barcelona at about 505 km", () => {
    expect(distanceKm(40.4168, -3.7038, 41.3874, 2.1686)).toBeCloseTo(505.2, 0);
  });
});

describe("fold", () => {
  it("drops case, accents and repeated spaces", () => {
    expect(fold("  Gasóleo   A ")).toBe("gasoleo a");
  });
});
