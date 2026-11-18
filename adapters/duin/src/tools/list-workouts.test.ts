import { afterEach, describe, expect, it, vi } from "vitest";
import { listWorkouts, listWorkoutsInput, resolveWindow, toWorkoutList } from "./list-workouts.js";
import workoutsFixture from "../__fixtures__/workouts.capture.json" with { type: "json" };
import type { DuinSession } from "../session.js";

/**
 * The fixture is a scrubbed, trimmed copy of a live response (2026-11-17), see
 * `__fixtures__/README.md`: real keys and structure, invented identities and
 * dates. What the rest pin is what the tool promises: the shape the model
 * receives, that the output is bounded and says so, and that a bad window is
 * refused before the service is asked.
 */
const WINDOW = { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-31T23:59:59Z") };

/** A workout identified by its plan name: the live response has no workout id. */
const entry = (n: number, completedAt: string | null): Record<string, unknown> => ({
  workoutPlanName: `w-${n}`,
  ...(completedAt === null ? {} : { completedAt }),
});

describe("toWorkoutList", () => {
  it("summarises each workout, most recent first, as the live response reports it", () => {
    const list = toWorkoutList(workoutsFixture, WINDOW, 20);

    expect(list.workouts).toEqual([
      {
        completedAt: "2026-10-18T23:59:59",
        timezone: "Europe/Madrid",
        name: null,
        planGroupType: null,
        exerciseCount: 1,
      },
      {
        completedAt: "2026-10-17T23:59:59",
        timezone: "Europe/Madrid",
        name: null,
        planGroupType: null,
        exerciseCount: 1,
      },
      {
        completedAt: "2026-10-17T19:08:17.216",
        timezone: "Europe/Madrid",
        name: "Full Body A",
        planGroupType: "USER_OWN",
        exerciseCount: 2,
      },
    ]);
  });

  it("never forwards what it was not asked for", () => {
    // `exercises[].sets` carries reps and weights. That is per-set health
    // detail and belongs to a tool a member asks for it with, not to a list of
    // workouts.
    const [first] = toWorkoutList(workoutsFixture, WINDOW, 20).workouts;

    expect(Object.keys(first ?? {}).sort()).toEqual([
      "completedAt",
      "exerciseCount",
      "name",
      "planGroupType",
      "timezone",
    ]);
    const out = JSON.stringify(toWorkoutList(workoutsFixture, WINDOW, 20));
    for (const leaked of ["numberOfReps", "weight", "workoutPlanImageUrl", "cdn.example", "Rutina diaria"]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("says how many the window held when it truncates", () => {
    // The real case, with the real window: 556 entries came back in one
    // response for 2025-01-01 to 2026-11-04. A model shown twenty rows would
    // otherwise read the member as having trained twenty times.
    const wide = { from: new Date("2025-01-01T00:00:00Z"), to: new Date("2026-11-04T00:00:00Z") };
    const rows = Array.from({ length: 556 }, (_, n) =>
      entry(n, new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString()),
    );

    const list = toWorkoutList(rows, wide, 20);

    expect(list).toMatchObject({ total: 556, returned: 20, truncated: true, undated: 0 });
    expect(list.workouts[0]?.name).toBe("w-555");
    expect(list.workouts.at(-1)?.name).toBe("w-536");
  });

  it("counts what fell in the window, not what the service sent back", () => {
    // The query parameters ask for a range; nobody has watched the service
    // honour them, and the field they would be honoured on is a guess here
    // too. Echoing the window while counting everything returned is how a
    // member gets told they trained five hundred times in October.
    const list = toWorkoutList(
      [
        entry(1, "2026-09-30T23:59:59Z"),
        entry(2, "2026-10-01T00:00:00Z"),
        entry(3, "2026-10-15T10:00:00Z"),
        entry(4, "2026-11-01T00:00:00Z"),
      ],
      WINDOW,
      20,
    );

    expect(list.workouts.map((w) => w.name)).toEqual(["w-3", "w-2"]);
    expect(list).toMatchObject({ total: 2, returned: 2, truncated: false, undated: 0 });
  });

  it("reports an untruncated list as such", () => {
    expect(toWorkoutList(workoutsFixture, WINDOW, 20)).toMatchObject({
      total: 3,
      returned: 3,
      truncated: false,
    });
    expect(toWorkoutList([], WINDOW, 20)).toMatchObject({ total: 0, returned: 0, truncated: false });
  });

  it("counts an entry it cannot date instead of guessing where it belongs", () => {
    // If `completedAt` ever arrives missing or malformed, this is where it
    // shows, rather than in rows silently sorted and truncated on a date
    // nobody could read. "We could not read the
    // dates" and "you did not train" are different answers.
    const list = toWorkoutList(
      [
        entry(1, null),
        entry(2, "2026-10-02T10:00:00Z"),
        entry(3, "not a date"),
        entry(4, "2026-10-09T10:00:00Z"),
      ],
      WINDOW,
      20,
    );

    expect(list.workouts.map((w) => w.name)).toEqual(["w-4", "w-2"]);
    expect(list).toMatchObject({ total: 2, returned: 2, undated: 2 });
  });

  it("reads an upstream timestamp with no zone as UTC, not as the host's", () => {
    // Pinned to a host west of Greenwich on purpose. Read as local, 23:30 on
    // 31 October becomes 1 November in New York and falls out of the window —
    // so the member's last session of the month disappears depending on where
    // the server runs, and nothing says which. Node honours a TZ changed at
    // runtime, so this is the one place the difference is observable: on a
    // host already in UTC no assertion could tell the two readings apart.
    const real = process.env["TZ"];
    process.env["TZ"] = "America/New_York";
    try {
      const list = toWorkoutList([entry(1, "2026-10-31T23:30:00")], WINDOW, 20);
      expect(list).toMatchObject({ total: 1, returned: 1, undated: 0 });
    } finally {
      if (real === undefined) delete process.env["TZ"];
      else process.env["TZ"] = real;
    }
  });

  it.each([
    ["a bare day", "2026-10-15", 1],
    ["a day outside the window", "2026-09-15", 0],
  ])("dates %s the same way on any runtime", (_label, completedAt, inWindow) => {
    // `2026-10-15Z` is what appending a bare Z would make, which V8 accepts and
    // the ISO grammar does not — so the same value would be dated on one
    // runtime and undated on another.
    const list = toWorkoutList([entry(1, completedAt)], WINDOW, 20);

    expect(list).toMatchObject({ total: inWindow, undated: 0 });
  });

  it("reads a compact offset, which is outside the ISO grammar, the way V8 does", () => {
    // `+0200` is not in the ECMAScript date-time grammar, so this is NOT
    // runtime-independent: it pins what V8 does today, so a change shows up
    // here instead of as quietly different counts.
    const list = toWorkoutList([entry(1, "2026-10-15T10:00:00+0200")], WINDOW, 20);

    expect(list).toMatchObject({ total: 1, undated: 0 });
  });

  it.each(["2026-02-30T10:00:00Z", "2026-04-31T10:00:00", "2026-02-30", "2025-02-29T10:00:00+02:00"])(
    "treats %j, a day the calendar lacks, as undated instead of rolling it over",
    (impossible) => {
      // `Date` reads 30 February as 2 March. Inside this window that would
      // count a workout in a month it never happened in.
      const window = { from: new Date("2025-01-01T00:00:00Z"), to: new Date("2026-12-31T00:00:00Z") };

      expect(toWorkoutList([entry(1, impossible)], window, 20)).toMatchObject({
        total: 0,
        returned: 0,
        undated: 1,
      });
    },
  );

  it("tells the model apart a month off the gym from dates it could not read", () => {
    // The description leans on exactly this pair: `total` zero with `undated`
    // above it means unreadable, not absent.
    const unreadable = toWorkoutList([entry(1, "not a date")], WINDOW, 20);
    const absent = toWorkoutList([], WINDOW, 20);

    expect(unreadable).toMatchObject({ total: 0, undated: 1 });
    expect(absent).toMatchObject({ total: 0, undated: 0 });
  });

  it("reports every entry as undated when the date field is not a date", () => {
    // The failure this is really for: the service sends epoch numbers, so
    // nothing is in the window and nothing is sortable. The answer must not be
    // an empty list that reads as a month off the gym.
    const list = toWorkoutList([entry(1, "1761984000"), entry(2, "1762070400")], WINDOW, 20);

    expect(list).toMatchObject({ total: 0, returned: 0, undated: 2 });
  });

  it("refuses a wrapped list: the live response is a bare array", () => {
    expect(() => toWorkoutList({ items: [entry(1, "2026-10-02T10:00:00Z")] }, WINDOW, 20)).toThrowError(
      /Keys received: items/,
    );
  });

  describe("completedAt is the gym's wall clock in `timezone`", () => {
    const at = (completedAt: string, timezone: string | null): Record<string, unknown> => ({
      workoutPlanName: "w",
      completedAt,
      ...(timezone === null ? {} : { timezone }),
    });

    it("places a late-night workout by the zone it was logged in, not by UTC", () => {
      // 00:30 on 1 November in Madrid (UTC+1 after the October change) is
      // 23:30 on 31 October UTC, so it belongs to October. Read as UTC it
      // would fall out of the month the member trained it in.
      const list = toWorkoutList([at("2026-11-01T00:30:00", "Europe/Madrid")], WINDOW, 20);

      expect(list).toMatchObject({ total: 1, undated: 0 });
    });

    it("keeps an early-morning workout out of the month before it", () => {
      // 01:00 on 1 October in Madrid (UTC+2, summer time) is 23:00 on 30
      // September UTC, so it is outside October. Read as UTC it would be in.
      const list = toWorkoutList([at("2026-10-01T01:00:00", "Europe/Madrid")], WINDOW, 20);

      expect(list).toMatchObject({ total: 0, undated: 0 });
    });

    it("falls back to reading the wall clock as UTC for a zone this runtime does not know", () => {
      const list = toWorkoutList([at("2026-10-01T01:00:00", "Mars/Olympus_Mons")], WINDOW, 20);

      expect(list).toMatchObject({ total: 1, undated: 0 });
    });

    it("reads a timestamp that names its own offset as it says, whatever the zone", () => {
      const list = toWorkoutList([at("2026-10-01T01:00:00+02:00", "America/New_York")], WINDOW, 20);

      expect(list).toMatchObject({ total: 0, undated: 0 });
    });
  });

  it("echoes the window it was given", () => {
    expect(toWorkoutList([], WINDOW, 20).window).toEqual({
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-31T23:59:59.000Z",
    });
  });

  it("fails loudly, naming keys and no values, when the response is not a list", () => {
    expect(() => toWorkoutList({ message: "secret-value" }, WINDOW, 20)).toThrowError(
      /Keys received: message/,
    );
    expect(() => toWorkoutList({ message: "secret-value" }, WINDOW, 20)).not.toThrowError(/secret-value/);
  });

  it("reads an entry with none of the fields as an undated, unnamed one, not as a failure", () => {
    expect(toWorkoutList([{}], WINDOW, 20)).toMatchObject({ total: 0, undated: 1 });
  });
});

describe("resolveWindow", () => {
  const now = new Date("2026-11-03T12:00:00Z");

  it("defaults to the 30 days before now", () => {
    expect(resolveWindow({}, now)).toEqual({ from: new Date("2026-10-04T12:00:00Z"), to: now });
  });

  it("counts the default back from `to`, so an old `to` still has a window", () => {
    const { from, to } = resolveWindow({ to: "2026-03-31" }, now);

    expect(from.toISOString()).toBe("2026-03-01T23:59:59.999Z");
    expect(to.toISOString()).toBe("2026-03-31T23:59:59.999Z");
  });

  it("takes a bare `to` date as the whole day, so asking for one day finds it", () => {
    const { from, to } = resolveWindow({ from: "2026-10-20", to: "2026-10-20" }, now);

    expect(from.toISOString()).toBe("2026-10-20T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-10-20T23:59:59.999Z");
  });

  it("keeps a full datetime exactly as given", () => {
    const { from } = resolveWindow({ from: "2026-10-20T08:30:00+02:00" }, now);

    expect(from.toISOString()).toBe("2026-10-20T06:30:00.000Z");
  });

  it("refuses a `from` after `to` without asking the service", () => {
    expect(() => resolveWindow({ from: "2026-10-31", to: "2026-10-01" }, now)).toThrowError(
      expect.objectContaining({ code: "invalid_input", message: expect.stringContaining("is after") }),
    );
  });

  it.each(["yesterday", "2026-13-01", "2026-02-30", ""])("refuses %j as a date", (bad) => {
    expect(() => resolveWindow({ from: bad }, now)).toThrowError(
      expect.objectContaining({ code: "invalid_input" }),
    );
  });

  it.each([
    // No offset: `new Date` would read these in whatever zone the process runs
    // in, so the same question would answer differently on a laptop in Madrid
    // and on a server in UTC, and nothing would say so.
    "2026-10-20T08:30:00",
    "2026-10-20T08:30",
    // Things `Date` accepts that are not ISO at all, engine by engine.
    "October 20, 2026",
    "2026/10/20",
    "1761984000",
  ])("refuses %j, which has no offset or is not ISO", (bad) => {
    expect(() => resolveWindow({ from: bad }, now)).toThrowError(
      expect.objectContaining({ code: "invalid_input" }),
    );
  });

  it.each(["2026-10-20T08:30:00Z", "2026-10-20T08:30Z", "2026-10-20T08:30:00.500+02:00"])(
    "accepts %j, which names the moment it means",
    (good) => {
      expect(() => resolveWindow({ from: good, to: "2026-12-01" }, now)).not.toThrow();
    },
  );

  it.each(["2026-02-30T00:00:00Z", "2026-04-31T12:00Z", "2025-02-29T00:00:00+01:00"])(
    "refuses %j, a day the calendar does not have",
    (impossible) => {
      // `new Date` answers 2 March for February the 30th, with no error at all,
      // so a window silently starts somewhere the caller never asked for.
      expect(() => resolveWindow({ from: impossible, to: "2026-12-01" }, now)).toThrowError(
        expect.objectContaining({ code: "invalid_input" }),
      );
    },
  );

  it("keeps a real day that only looks like a rollover in another zone", () => {
    // 2026-10-01T23:00:00-05:00 is 2 October in UTC. The calendar check reads
    // the day the caller wrote, not the day it lands on, or every evening
    // timestamp west of Greenwich would be refused.
    expect(() =>
      resolveWindow({ from: "2026-10-01T23:00:00-05:00", to: "2026-12-01" }, now),
    ).not.toThrow();
  });
});

describe("listWorkoutsInput", () => {
  it("defaults the limit to 20 and caps it", () => {
    expect(listWorkoutsInput.parse({}).limit).toBe(20);
    expect(() => listWorkoutsInput.parse({ limit: 101 })).toThrow();
    expect(() => listWorkoutsInput.parse({ limit: 0 })).toThrow();
  });
});

describe("list_workouts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function session(payload: unknown): { session: DuinSession; requestJson: ReturnType<typeof vi.fn> } {
    const requestJson = vi.fn().mockResolvedValue(payload);
    const fake = {
      egymHttp: { requestJson },
      auth: { token: vi.fn().mockResolvedValue({ gymLocationId: "club-9" }) },
    } as unknown as DuinSession;
    return { session: fake, requestJson };
  }

  it("asks eGym for the window at the member's own gym", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-03T12:00:00Z") });
    const { session: fake, requestJson } = session(workoutsFixture);

    await listWorkouts.execute(fake, listWorkoutsInput.parse({}), {} as never);

    expect(requestJson).toHaveBeenCalledWith("/mwa/api/workouts/v1.0/workouts", {
      query: {
        completedAfter: "2026-10-04T12:00:00Z",
        completedBefore: "2026-11-03T12:00:00Z",
        gymLocationId: "club-9",
        measurementSystem: "METRIC",
        locale: "es-ES",
      },
    });
  });

  // Live, 2026-11-18: `2026-11-16T00:00:00.000Z` is refused with 400
  // `completedBefore-wrongFormat`, and the same instant without the fraction
  // is answered 200. Whole seconds only, widened outwards so the last second of
  // a day (where connected-app sessions are stamped, 23:59:59) stays inside.
  it("sends whole-second bounds, widened outwards, never a fraction", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-18T10:15:30.500Z") });
    const { session: fake, requestJson } = session([]);

    await listWorkouts.execute(fake, listWorkoutsInput.parse({ from: "2026-11-16", to: "2026-11-17" }), {} as never);
    await listWorkouts.execute(
      fake,
      listWorkoutsInput.parse({ from: "2026-11-17T08:00:00.250Z" }),
      {} as never,
    );

    expect(requestJson.mock.calls[0]?.[1]).toMatchObject({
      query: { completedAfter: "2026-11-16T00:00:00Z", completedBefore: "2026-11-18T00:00:00Z" },
    });
    expect(requestJson.mock.calls[1]?.[1]).toMatchObject({
      query: { completedAfter: "2026-11-17T08:00:00Z", completedBefore: "2026-11-18T10:15:31Z" },
    });
  });

  it("does not call the service at all for an inverted window", async () => {
    const { session: fake, requestJson } = session([]);

    await expect(
      listWorkouts.execute(fake, listWorkoutsInput.parse({ from: "2026-10-31", to: "2026-10-01" }), {} as never),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it("forwards the caller's limit and returns what the mapping produced", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-03T12:00:00Z") });
    const rows = Array.from({ length: 30 }, (_, n) => entry(n, `2026-10-${String(n + 1).padStart(2, "0")}T10:00:00Z`));
    const { session: fake } = session(rows);
    const input = listWorkoutsInput.parse({ limit: 5, from: "2026-10-01" });

    const result = await listWorkouts.execute(fake, input, {} as never);

    // Compared with the mapping run directly: the numbers alone would pass
    // for a tool that ignored `limit` and happened to default to 5.
    expect(result).toEqual(
      toWorkoutList(rows, resolveWindow(input, new Date("2026-11-03T12:00:00Z")), 5),
    );
    expect(result).toMatchObject({ total: 30, returned: 5, truncated: true });
  });

  it("is read-only, declares no third-party data and is not cached", () => {
    expect(listWorkouts.readOnly).toBe(true);
    expect(listWorkouts.thirdPartyData).toBeUndefined();
    expect(listWorkouts.cacheTtlMs).toBeUndefined();
  });
});
