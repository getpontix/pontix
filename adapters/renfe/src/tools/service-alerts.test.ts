import { afterEach, describe, expect, it, vi } from "vitest";
import { ALERTS } from "../__fixtures__/realtime.js";
import type { RenfeSession } from "../session.js";
import { serviceAlertsInput, serviceAlertsTool } from "./service-alerts.js";

afterEach(() => {
  vi.useRealTimers();
});

async function run(input: object): Promise<Record<string, any>> {
  vi.useFakeTimers({ now: new Date("2026-12-07T07:00:00Z") });
  const session = { feed: vi.fn(async () => ALERTS) } as unknown as RenfeSession;
  return (await serviceAlertsTool.execute(session, serviceAlertsInput.parse(input), {} as never)) as Record<string, any>;
}

describe("service_alerts", () => {
  it("lists current alerts, newest first, without those that ended", async () => {
    const out = await run({});
    expect(out["attribution"]).toBe("Data: Renfe (CC BY 4.0)");
    expect(out["total"]).toBe(2);
    expect(out["alerts"]).toEqual([
      {
        id: "AVISO_1",
        text: "#Madc4 retrasos por una avería en Getafe Sector 3",
        since: "2026-12-07T05:00:00.000Z",
        until: null,
        routeIds: ["10T0011C4", "10T0012C4"],
        stopIds: [],
      },
      {
        id: "AVISO_2",
        text: "ASCENSOR 3 fuera de servicio.\nLINEA C10",
        since: "2026-12-06T05:00:00.000Z",
        until: null,
        routeIds: [],
        stopIds: ["10101"],
      },
    ]);
  });

  it("filters by words in the text, ignoring case and accents", async () => {
    const out = await run({ query: "AVERIA getafe" });
    expect(out["alerts"].map((alert: { id: string }) => alert.id)).toEqual(["AVISO_1"]);
    expect((await run({ query: "Atocha" }))["total"]).toBe(0);
  });

  it("limits the list but reports the total", async () => {
    const out = await run({ limit: 1 });
    expect(out["alerts"]).toHaveLength(1);
    expect(out["total"]).toBe(2);
  });

  it("is read-only, short-cached and attributed in both languages", () => {
    expect(serviceAlertsTool.readOnly).toBe(true);
    expect(serviceAlertsTool.thirdPartyData).toBeUndefined();
    expect(serviceAlertsTool.cacheTtlMs).toBe(30_000);
    expect(serviceAlertsTool.description).toContain("CC BY 4.0");
    expect(serviceAlertsTool.descriptions?.["es"]).toContain("CC BY 4.0");
  });
});
