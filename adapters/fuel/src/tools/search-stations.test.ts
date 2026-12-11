import { describe, expect, it, vi } from "vitest";
import { DIESEL_PAYLOAD, PRODUCTS, PROVINCES } from "../__fixtures__/payloads.js";
import { toPriceList, toProducts, toProvinces } from "../parse.js";
import type { FuelSession } from "../session.js";
import { searchStationsInput, searchStationsTool } from "./search-stations.js";

const prices = toPriceList(DIESEL_PAYLOAD);

function session(): FuelSession & { stationsFor: ReturnType<typeof vi.fn> } {
  return {
    products: async () => toProducts(PRODUCTS),
    provinces: async () => toProvinces(PROVINCES),
    stationsFor: vi.fn(async () => prices),
    allStations: async () => {
      throw new Error("not used");
    },
    healthcheck: async () => undefined,
    close: async () => undefined,
  };
}

const SANTANDER_CENTRE = { latitude: 43.4623, longitude: -3.81 };

async function run(input: Record<string, unknown>, s = session()) {
  const parsed = searchStationsInput.parse(input);
  return (await searchStationsTool.execute(s, parsed, {} as never)) as {
    product: { abbreviation: string };
    updatedAt: string | null;
    total: number;
    returned: number;
    attribution: string;
    stations: { stationId: string; price: number; unit: string; distanceKm: number | null; publicSale: boolean }[];
  };
}

describe("search by point", () => {
  it("sorts by price then distance, with the distance, the unit and the time of the data", async () => {
    const out = await run({ product: "diesel", ...SANTANDER_CENTRE, radiusKm: 10 });

    expect(out.product.abbreviation).toBe("GOA");
    expect(out.updatedAt).toBe("2026-12-10T17:03:43.000Z");
    expect(out.attribution).toContain("datos.gob.es");
    // 9632 is the cheapest; 16433 and 14940 tie at 1.479 and the nearer (16433) comes first.
    expect(out.stations.map((station) => station.stationId)).toEqual(["9632", "16433", "14940", "1053", "1000", "1035"]);
    expect(out.stations[0]).toMatchObject({ price: 1.459, unit: "EUR/l", publicSale: true });
    const distances = out.stations.map((station) => station.distanceKm as number);
    expect(distances[1]).toBeLessThan(distances[2] as number);
    expect(distances[1]).toBe(2.1);
    expect(out.stations.every((station) => typeof station.distanceKm === "number")).toBe(true);
  });

  it("keeps only the stations inside the radius", async () => {
    const out = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 3 });
    expect(out.stations.map((station) => station.stationId)).toEqual(["16433", "1053", "1000"]);
    expect(out.stations.every((station) => (station.distanceKm as number) <= 3)).toBe(true);
  });

  it("compares the radius with the unrounded distance, so the shown rounding lets no station in", async () => {
    // Station 14940 is 4.627 km from the point and shows as 4.6 km.
    const tight = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 4.61 });
    const loose = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 4.63 });
    expect(tight.stations.map((station) => station.stationId)).not.toContain("14940");
    expect(loose.stations.find((station) => station.stationId === "14940")?.distanceKm).toBe(4.6);
  });

  it("reaches Torrelavega only with a wide enough radius", async () => {
    const near = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 10 });
    const wide = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 50 });
    expect(near.stations.map((station) => station.stationId)).not.toContain("1015");
    expect(wide.stations.map((station) => station.stationId)).toContain("1015");
  });

  it("cuts to the limit and still reports the total", async () => {
    const out = await run({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 50, limit: 2 });
    expect(out.returned).toBe(2);
    expect(out.total).toBe(7);
    expect(out.stations.map((station) => station.stationId)).toEqual(["9632", "16433"]);
  });

  it("leaves out restricted-sale stations unless asked, and ranks them when asked", async () => {
    const without = await run({ product: "GOA", ...SANTANDER_CENTRE });
    expect(without.stations.map((station) => station.stationId)).not.toContain("99999");

    const withRestricted = await run({ product: "GOA", ...SANTANDER_CENTRE, includeRestricted: true });
    expect(withRestricted.stations[0]).toMatchObject({ stationId: "99999", price: 1.399, publicSale: false });
  });

  it("skips a station with no coordinates and one with no price", async () => {
    const rows = [
      { ...DIESEL_PAYLOAD.ListaEESSPrecio[0], IDEESS: "1", Latitud: "", "Longitud (WGS84)": "" },
      { ...DIESEL_PAYLOAD.ListaEESSPrecio[1], IDEESS: "2", PrecioProducto: "" },
      DIESEL_PAYLOAD.ListaEESSPrecio[2],
    ];
    const s = session();
    s.stationsFor.mockResolvedValue(toPriceList({ ...DIESEL_PAYLOAD, ListaEESSPrecio: rows }));
    const out = await run({ product: "GOA", ...SANTANDER_CENTRE }, s);
    expect(out.stations.map((station) => station.stationId)).toEqual(["9632"]);
  });
});

describe("search by name", () => {
  it("finds a municipality, by name, with no distance", async () => {
    const out = await run({ product: "GOA", municipality: "santander" });
    // 16433 and 14940 tie on price and neither has a distance, so the id settles it.
    expect(out.stations.map((station) => station.stationId)).toEqual(["9632", "14940", "16433", "1053", "1000"]);
    expect(out.stations.every((station) => station.distanceKm === null)).toBe(true);
  });

  it("finds a province by name or number", async () => {
    expect((await run({ product: "GOA", province: "Cantabria" })).total).toBe(7);
    expect((await run({ product: "GOA", province: "39", limit: 1 })).stations[0]?.stationId).toBe("9632");
    expect((await run({ product: "GOA", province: "Madrid" })).total).toBe(0);
  });

  it("combines a point with a municipality, and gives distances", async () => {
    const out = await run({ product: "GOA", municipality: "Torrelavega", ...SANTANDER_CENTRE, radiusKm: 50 });
    expect(out.stations.map((station) => station.stationId)).toEqual(["1015"]);
    expect(out.stations[0]?.distanceKm).toBeGreaterThan(15);
  });

  it("answers a place with no stations with an empty list, not an error", async () => {
    expect(await run({ product: "GOA", municipality: "Atlantis" })).toMatchObject({ total: 0, returned: 0, stations: [] });
  });
});

describe("the product", () => {
  it("asks the session for the resolved product's id", async () => {
    const s = session();
    await run({ product: "diesel", province: "Cantabria" }, s);
    expect(s.stationsFor).toHaveBeenCalledWith("4");
  });

  it("refuses an unknown fuel before fetching any station list", async () => {
    const s = session();
    await expect(run({ product: "uranium", province: "Cantabria" }, s)).rejects.toMatchObject({ code: "invalid_input" });
    expect(s.stationsFor).not.toHaveBeenCalled();
  });
});

describe("the input", () => {
  it("needs a place: a point, a municipality or a province", async () => {
    await expect(run({ product: "GOA" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("needs latitude and longitude together", async () => {
    await expect(run({ product: "GOA", latitude: 43.4 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(run({ product: "GOA", longitude: -3.8, province: "Cantabria" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses an unknown province before fetching any station list", async () => {
    const s = session();
    await expect(run({ product: "GOA", province: "Atlantis" }, s)).rejects.toMatchObject({ code: "invalid_input" });
    expect(s.stationsFor).not.toHaveBeenCalled();
  });

  it("applies the defaults and the hard caps", () => {
    expect(searchStationsInput.parse({ product: "GOA", province: "Cantabria" })).toMatchObject({ radiusKm: 10, limit: 10, includeRestricted: false });
    expect(() => searchStationsInput.parse({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 51 })).toThrow();
    expect(() => searchStationsInput.parse({ product: "GOA", ...SANTANDER_CENTRE, radiusKm: 0 })).toThrow();
    expect(() => searchStationsInput.parse({ product: "GOA", province: "x", limit: 51 })).toThrow();
    expect(() => searchStationsInput.parse({ product: "GOA", latitude: 91, longitude: 0 })).toThrow();
    expect(() => searchStationsInput.parse({ product: "  " })).toThrow();
  });
});
