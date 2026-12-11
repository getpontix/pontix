import { describe, expect, it, vi } from "vitest";
import { FULL_PAYLOAD } from "../__fixtures__/payloads.js";
import { toFullList } from "../parse.js";
import type { FuelSession } from "../session.js";
import { getStationInput, getStationTool } from "./get-station.js";

const full = toFullList(FULL_PAYLOAD);

function session() {
  const allStations = vi.fn(async () => full);
  return { allStations, session: { allStations } as unknown as FuelSession };
}

const call = (s: FuelSession, stationId: string) => getStationTool.execute(s, getStationInput.parse({ stationId }), {} as never) as Promise<Record<string, unknown>>;

describe("get_station", () => {
  it("returns the station with every price it has, and when they were taken", async () => {
    const out = await call(session().session, "1000");
    expect(out).toMatchObject({
      updatedAt: "2026-12-10T17:03:43.000Z",
      station: { stationId: "1000", brand: "MOEVE", municipality: "Santander", province: "CANTABRIA", hours: "L-D: 24H", latitude: 43.458028, longitude: -3.828917, publicSale: true },
    });
    expect(out["prices"]).toEqual([
      { product: "Gasoleo A", price: 1.769 },
      { product: "Gasoleo B", price: 1.625 },
      { product: "Gasoleo Premium", price: 1.874 },
      { product: "Gasolina 95 E5", price: 1.559 },
      { product: "Gasolina 98 E5", price: 1.694 },
    ]);
    expect(String(out["attribution"])).toContain("datos.gob.es");
  });

  it("marks a restricted-sale station", async () => {
    const out = (await call(session().session, "99999")) as { station: { publicSale: boolean } };
    expect(out.station.publicSale).toBe(false);
  });

  it("refuses an unknown station as invalid_input", async () => {
    await expect(call(session().session, "424242")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("reads the full list from the session", async () => {
    const { allStations, session: s } = session();
    await call(s, "1000");
    expect(allStations).toHaveBeenCalledOnce();
  });

  it("takes digits only", () => {
    expect(() => getStationInput.parse({ stationId: "10 00" })).toThrow();
    expect(() => getStationInput.parse({ stationId: "../x" })).toThrow();
    expect(() => getStationInput.parse({})).toThrow();
  });
});
