import { describe, expect, it } from "vitest";
import { ALERTS, TRIP_UPDATES, TRIP_UPDATES_LD, VEHICLE_POSITIONS } from "./__fixtures__/realtime.js";
import { assertFeed, isCurrent, parseAlerts, parseTripUpdates, parseVehiclePositions } from "./realtime.js";

const seconds = (instant: string): number => Date.parse(instant) / 1000;

describe("parseTripUpdates", () => {
  it("reads the trip, its overall delay and the estimate at each stop, with string numbers", () => {
    const { updates, timestamp } = parseTripUpdates(TRIP_UPDATES_LD, "trip_updates_LD");
    expect(timestamp).toBe(seconds("2026-12-07T07:00:20Z"));
    expect(updates[0]).toEqual({
      tripId: "00100-WEEK",
      delay: 240,
      stops: [
        { stopId: "65000", time: seconds("2026-12-07T08:34:00Z"), delay: 240 },
        // A departure stands in when there is no arrival.
        { stopId: "71801", time: seconds("2026-12-07T10:20:00Z"), delay: 300 },
        { stopId: "99999", time: undefined, delay: undefined },
      ],
    });
    expect(updates[1]).toMatchObject({ tripId: "00101-WEEK", delay: 0, stops: [] });
  });

  it("drops an implausible delay instead of reporting it", () => {
    const { updates } = parseTripUpdates(TRIP_UPDATES, "trip_updates");
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ tripId: "4143J24722C1", delay: undefined });
    expect(updates[0]?.stops[0]).toMatchObject({ stopId: "60911", delay: undefined });
    expect(updates[0]?.stops[0]?.time).toBe(seconds("2026-12-07T07:01:00Z"));
  });

  it("accepts an empty or missing entity list only with a GTFS-RT header", () => {
    expect(parseTripUpdates({ header: { gtfsRealtimeVersion: "2.0" }, entity: [] }, "trip_updates").updates).toEqual([]);
    expect(parseTripUpdates({ header: {} }, "trip_updates").updates).toEqual([]);
    for (const payload of [{}, { entity: [] }, { unrelated: true }, { header: "x", entity: [] }, []]) {
      expect(() => parseTripUpdates(payload, "trip_updates"), JSON.stringify(payload)).toThrow(/not a GTFS-RT document/);
      expect(() => assertFeed(payload, "alerts"), JSON.stringify(payload)).toThrow(
        expect.objectContaining({ code: "upstream_changed" }),
      );
    }
    expect(() => assertFeed({ header: {}, entity: [] }, "alerts")).not.toThrow();
  });

  it("rejects an object whose entity is not a list, header or not", () => {
    expect(() => assertFeed({ header: {}, entity: {} }, "alerts")).toThrow(/not a GTFS-RT document/);
    expect(() => assertFeed({ entity: "nope" }, "alerts")).toThrow(/not a GTFS-RT document/);
  });

  it("reads anything that is not a feed as upstream_changed", () => {
    expect(() => parseTripUpdates("<html>", "trip_updates")).toThrow(/not a GTFS-RT document/);
    expect(() => parseTripUpdates({ entity: "nope" }, "trip_updates")).toThrow(/not a GTFS-RT document/);
    expect(() => parseTripUpdates(null, "trip_updates_LD")).toThrow(expect.objectContaining({ code: "upstream_changed" }));
  });
});

describe("parseVehiclePositions", () => {
  it("keeps the vehicles that have a position", () => {
    expect(parseVehiclePositions(VEHICLE_POSITIONS)).toEqual([
      {
        tripId: "4143J24722C1",
        latitude: 38.329018,
        longitude: -0.5086223,
        status: "INCOMING_AT",
        stopId: "62109",
        time: seconds("2026-12-07T06:59:50Z"),
      },
    ]);
  });
});

describe("parseAlerts", () => {
  const alerts = parseAlerts(ALERTS);

  it("prefers the Spanish text, tidies line breaks and de-duplicates the affected ids", () => {
    expect(alerts.map((alert) => alert.id)).toEqual(["AVISO_1", "AVISO_2", "AVISO_ENDED"]);
    expect(alerts[0]).toMatchObject({
      text: "#Madc4 retrasos por una avería en Getafe Sector 3",
      routeIds: ["10T0011C4", "10T0012C4"],
      stopIds: [],
      start: seconds("2026-12-07T05:00:00Z"),
      end: undefined,
    });
    expect(alerts[1]?.text).toBe("ASCENSOR 3 fuera de servicio.\nLINEA C10");
    expect(alerts[1]?.stopIds).toEqual(["10101"]);
  });

  it("skips an alert with no text", () => {
    expect(alerts.find((alert) => alert.id === "AVISO_EMPTY")).toBeUndefined();
  });

  it("tells a current alert from one that ended", () => {
    const now = seconds("2026-12-07T07:00:00Z");
    expect(alerts.map((alert) => isCurrent(alert, now))).toEqual([true, true, false]);
  });
});
