import { describe, expect, it, vi } from "vitest";
import { GTFS_FIXTURE } from "../__fixtures__/gtfs.js";
import { TRIP_UPDATES, TRIP_UPDATES_LD, VEHICLE_POSITIONS } from "../__fixtures__/realtime.js";
import { parseGtfs } from "../gtfs.js";
import type { FeedName } from "../realtime.js";
import type { RenfeSession } from "../session.js";
import { trainStatusInput, trainStatusTool } from "./train-status.js";

const gtfs = parseGtfs(GTFS_FIXTURE);

const FEEDS: Record<FeedName, unknown> = {
  trip_updates: TRIP_UPDATES,
  trip_updates_LD: TRIP_UPDATES_LD,
  vehicle_positions: VEHICLE_POSITIONS,
  alerts: {},
};

function session(
  overrides: Partial<Record<FeedName, () => Promise<unknown>>> = {},
  load: () => Promise<typeof gtfs> = async () => gtfs,
) {
  const timetable = vi.fn(load);
  const feed = vi.fn((name: FeedName) => (overrides[name] ?? (() => Promise.resolve(FEEDS[name])))());
  return { session: { feed, timetable } as unknown as RenfeSession, feed, timetable };
}

const status = async (tripId: string, s: RenfeSession) =>
  (await trainStatusTool.execute(s, trainStatusInput.parse({ tripId }), {} as never)) as Record<string, any>;

describe("train_status", () => {
  it("reports a late long-distance train with its next stops in local time and names from the timetable", async () => {
    const out = await status("00100-WEEK", session().session);
    expect(out["found"]).toBe(true);
    expect(out["attribution"]).toBe("Data: Renfe (CC BY 4.0)");
    expect(out["feedUpdatedAt"]).toBe("2026-12-07T07:00:20.000Z");
    expect(out["trains"]).toEqual([
      {
        tripId: "00100-WEEK",
        trainNumber: "00100",
        service: "AVE",
        headingTo: "Barcelona-Sants",
        status: "late",
        delayMinutes: 4,
        nextStops: [
          { stopId: "65000", stopName: "Zaragoza-Delicias", expectedAt: "09:34", delayMinutes: 4 },
          { stopId: "71801", stopName: "Barcelona-Sants", expectedAt: "11:20", delayMinutes: 5 },
          { stopId: "99999", stopName: null, expectedAt: null, delayMinutes: null },
        ],
        position: null,
      },
    ]);
  });

  it("says on time for a train with no delay, and early when it is ahead", async () => {
    const s = session().session;
    expect((await status("00101-WEEK", s))["trains"][0]).toMatchObject({ status: "on time", delayMinutes: 0 });
    // No overall delay in the feed: the first stop's stands in.
    expect((await status("00400-WEEK", s))["trains"][0]).toMatchObject({ status: "early", delayMinutes: -3 });
  });

  it("reports a long delay in minutes", async () => {
    expect((await status("00200-ALL", session().session))["trains"][0]).toMatchObject({ status: "late", delayMinutes: 51 });
  });

  it("matches a train number against every trip of that train", async () => {
    const out = await status("00100", session().session);
    expect(out["trains"].map((train: { tripId: string }) => train.tripId)).toEqual(["00100-WEEK"]);
  });

  it("does not match a prefix shorter than a train number", async () => {
    expect((await status("001", session().session))["found"]).toBe(false);
  });

  it("gives a commuter train's position, with an implausible delay left out and no timetable names", async () => {
    const out = await status("4143J24722C1", session().session);
    expect(out["trains"][0]).toMatchObject({
      tripId: "4143J24722C1",
      trainNumber: null,
      status: "unknown",
      delayMinutes: null,
      position: {
        latitude: 38.329018,
        longitude: -0.5086223,
        status: "INCOMING_AT",
        stopId: "62109",
        stopName: null,
        reportedAt: "2026-12-07T06:59:50.000Z",
      },
    });
  });

  it("says a train is not in the feeds, without downloading the timetable", async () => {
    const { session: s, timetable } = session();
    const out = await status("9999999999", s);
    expect(out).toMatchObject({ found: false, trains: [] });
    expect(out["note"]).toMatch(/running or about to leave/);
    expect(timetable).not.toHaveBeenCalled();
  });

  it("still reports the delay when the timetable is down", async () => {
    const out = await status("00100-WEEK", session({}, () => Promise.reject(new Error("down"))).session);
    expect(out["trains"][0]).toMatchObject({ status: "late", trainNumber: null, headingTo: null });
    expect(out["trains"][0].nextStops[0]).toMatchObject({ stopName: null, expectedAt: "09:34" });
  });

  it("still answers when one trip feed is down, and fails when both are", async () => {
    const down = () => Promise.reject(Object.assign(new Error("503"), { code: "upstream_unavailable" }));
    expect((await status("00100-WEEK", session({ trip_updates: down }).session))["found"]).toBe(true);
    await expect(status("00100-WEEK", session({ trip_updates: down, trip_updates_LD: down }).session)).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
  });

  it("treats a trip feed that loads but is malformed as a partial answer, with a note", async () => {
    const bad = () => Promise.resolve({ unrelated: true });
    const out = await status("00100-WEEK", session({ trip_updates: bad }).session);
    expect(out["found"]).toBe(true);
    expect(out["note"]).toMatch(/trip_updates feed could not be read/);

    const lost = await status("4143J24722C1", session({ trip_updates_LD: bad }).session);
    expect(lost["found"]).toBe(true);
    expect(lost["note"]).toMatch(/trip_updates_LD feed could not be read/);

    // Both unusable, one malformed and one unreachable: an error, not an empty answer.
    const down = () => Promise.reject(Object.assign(new Error("503"), { code: "upstream_unavailable" }));
    await expect(status("00100-WEEK", session({ trip_updates: bad, trip_updates_LD: bad }).session)).rejects.toMatchObject({
      code: "upstream_changed",
    });
    await expect(status("00100-WEEK", session({ trip_updates: down, trip_updates_LD: bad }).session)).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
  });

  it("reports how many trips match and cuts the list with a note when there are too many", async () => {
    const many = {
      header: {},
      entity: Array.from({ length: 8 }, (_, index) => ({
        tripUpdate: { trip: { tripId: `0777${index}-2026-12-0${index + 1}` }, delay: 0, stopTimeUpdate: [] },
      })),
    };
    const out = await status("0777", session({ trip_updates_LD: () => Promise.resolve(many) }).session);
    expect(out["total"]).toBe(8);
    expect(out["truncated"]).toBe(true);
    expect(out["trains"]).toHaveLength(5);
    expect(out["note"]).toMatch(/8 trips match; only the first 5/);

    const one = await status("00100-WEEK", session().session);
    expect(one).toMatchObject({ total: 1, truncated: false });
    expect(one).not.toHaveProperty("note");
  });

  it("ignores a malformed positions feed", async () => {
    const out = await status("4143J24722C1", session({ vehicle_positions: () => Promise.resolve("<html>") }).session);
    expect(out["trains"][0].position).toBeNull();
  });

  it("is read-only, short-cached and attributed in both languages", () => {
    expect(trainStatusTool.readOnly).toBe(true);
    expect(trainStatusTool.cacheTtlMs).toBe(30_000);
    expect(trainStatusTool.description).toContain("CC BY 4.0");
    expect(trainStatusTool.descriptions?.["es"]).toContain("CC BY 4.0");
  });
});
