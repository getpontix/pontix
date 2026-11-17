import { describe, expect, it, vi } from "vitest";
import { listPlans, listPlansInput, toPlanList } from "./list-plans.js";
import plansFixture from "../__fixtures__/plans.capture.json" with { type: "json" };
import type { DuinSession } from "../session.js";

/**
 * The keys are the ones the capture recorded; the values are invented. The
 * embedded activity is deliberately fat, because that is what the real
 * response is made of and what the summary has to leave behind.
 */
const activity = {
  id: "a-1",
  name: { es: "Press banca", en: "Bench press" },
  synonyms: ["press de pecho"],
  muscleMapping: { chest: 1 },
  difficulty: "MEDIUM",
  met: 5,
  images: ["https://cdn.example/img-1.png"],
  videos: ["https://cdn.example/vid-1.mp4"],
  equipmentsV2: [{ id: "bench" }],
};

const plan = (id: string, groupType: string | undefined, exercises = 2): Record<string, unknown> => ({
  id,
  name: `Plan ${id}`,
  editable: groupType === "USER_OWN",
  deletable: groupType === "USER_OWN",
  exerciseValueSource: "MANUAL_INPUT",
  ...(groupType === undefined ? {} : { groupType }),
  plannedExercises: Array.from({ length: exercises }, () => ({ activity, sets: [{ numberOfReps: 10 }] })),
});

describe("toPlanList against a live response", () => {
  // `plans.capture.json` is a scrubbed, trimmed copy of the v1.1 available-plans
  // response (2026-11-17): one plan of each kind the member sees.
  it("reads each kind of plan, with the editable and deletable flags the service sent", () => {
    const list = toPlanList(plansFixture, undefined, 20);

    expect(list.plans).toEqual([
      {
        id: "9000000000001",
        name: "Full Body A",
        groupType: "USER_OWN",
        exerciseValueSource: "HISTORIC",
        editable: true,
        deletable: true,
        exerciseCount: 2,
      },
      {
        id: "9000000000004",
        name: "Assigned plan 1",
        groupType: "TRAINER_ASSIGNED",
        exerciseValueSource: "HISTORIC",
        editable: false,
        deletable: false,
        exerciseCount: 2,
      },
      {
        id: "9000000000007",
        name: "👩‍🦰👨‍🦰 Bienestar +60 | Fuerza General",
        groupType: "BRAND_SPECIFIC",
        exerciseValueSource: "MANUAL_INPUT",
        editable: false,
        deletable: false,
        exerciseCount: 2,
      },
    ]);
    expect(list.groups).toEqual({ USER_OWN: 1, TRAINER_ASSIGNED: 1, BRAND_SPECIFIC: 1, other: 0 });
  });

  it("leaves the embedded activities, images and ids of the catalogue out of the result", () => {
    const out = JSON.stringify(toPlanList(plansFixture, undefined, 20));

    for (const leaked of ["muscleMapping", "cdn.example", "00000000-0000", "Treadmill", "numberOfReps"]) {
      expect(out).not.toContain(leaked);
    }
  });
});

describe("toPlanList", () => {
  it("summarises a plan without its embedded activities or sets", () => {
    const list = toPlanList([plan("p-1", "USER_OWN", 3)], undefined, 20);

    expect(list.plans).toEqual([
      {
        id: "p-1",
        name: "Plan p-1",
        groupType: "USER_OWN",
        exerciseValueSource: "MANUAL_INPUT",
        editable: true,
        deletable: true,
        exerciseCount: 3,
      },
    ]);
    // The reason the summary exists: all of this is in the response, and none
    // of it may reach the model.
    const out = JSON.stringify(list);
    for (const leaked of ["Press banca", "muscleMapping", "numberOfReps", "videos", "cdn.example"]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("reports a plan the member cannot change as cannot, not as unknown", () => {
    // The gym's own plans come back `editable: false`. The mapper vocabulary
    // has no boolean coercion, and `present` answers true for any key that
    // exists, so every brand plan would have told the member they could edit
    // it. The flags are read off the raw row instead. Null is kept for a third
    // case: the service said nothing.
    const [brand] = toPlanList([plan("b-1", "BRAND_SPECIFIC")], undefined, 20).plans;
    expect(brand).toMatchObject({ editable: false, deletable: false });

    const silent = { id: "x", name: "No flags", plannedExercises: [] };
    expect(toPlanList([silent], undefined, 20).plans[0]).toMatchObject({
      editable: null,
      deletable: null,
    });
  });

  it("puts the member's own plans first, so a large catalogue cannot push them past the limit", () => {
    const rows = [
      ...Array.from({ length: 50 }, (_, n) => plan(`b-${n}`, "BRAND_SPECIFIC")),
      plan("t-1", "TRAINER_ASSIGNED"),
      plan("u-1", "USER_OWN"),
      plan("u-2", "USER_OWN"),
    ];

    const list = toPlanList(rows, undefined, 3);

    expect(list.plans.map((p) => p.id)).toEqual(["u-1", "u-2", "t-1"]);
  });

  it("keeps the service's order within a group", () => {
    const list = toPlanList(
      [plan("b-2", "BRAND_SPECIFIC"), plan("u-9", "USER_OWN"), plan("b-1", "BRAND_SPECIFIC"), plan("u-3", "USER_OWN")],
      undefined,
      20,
    );

    expect(list.plans.map((p) => p.id)).toEqual(["u-9", "u-3", "b-2", "b-1"]);
  });

  it("reports a count per group whatever is filtered or truncated", () => {
    const rows = [
      plan("u-1", "USER_OWN"),
      plan("u-2", "USER_OWN"),
      plan("t-1", "TRAINER_ASSIGNED"),
      ...Array.from({ length: 5 }, (_, n) => plan(`b-${n}`, "BRAND_SPECIFIC")),
    ];

    expect(toPlanList(rows, undefined, 2)).toMatchObject({
      total: 8,
      returned: 2,
      truncated: true,
      groups: { USER_OWN: 2, TRAINER_ASSIGNED: 1, BRAND_SPECIFIC: 5, other: 0 },
    });
    // Filtering narrows the rows, not what the gym is said to hold.
    expect(toPlanList(rows, "USER_OWN", 20)).toMatchObject({
      total: 2,
      returned: 2,
      truncated: false,
      groups: { USER_OWN: 2, TRAINER_ASSIGNED: 1, BRAND_SPECIFIC: 5, other: 0 },
    });
  });

  it("filters to one group", () => {
    const rows = [plan("u-1", "USER_OWN"), plan("t-1", "TRAINER_ASSIGNED"), plan("b-1", "BRAND_SPECIFIC")];

    expect(toPlanList(rows, "TRAINER_ASSIGNED", 20).plans.map((p) => p.id)).toEqual(["t-1"]);
  });

  it("counts a group it does not know as `other`, and lists it last", () => {
    const list = toPlanList([plan("x-1", "SEASONAL"), plan("n-1", undefined), plan("u-1", "USER_OWN")], undefined, 20);

    expect(list.plans.map((p) => p.id)).toEqual(["u-1", "x-1", "n-1"]);
    expect(list.groups).toMatchObject({ USER_OWN: 1, other: 2 });
  });

  it("reports an empty answer as such", () => {
    expect(toPlanList([], undefined, 20)).toMatchObject({ total: 0, returned: 0, truncated: false });
  });

  it("refuses a wrapped list: the live response is a bare array", () => {
    expect(() => toPlanList({ items: [plan("u-1", "USER_OWN")] }, undefined, 20)).toThrowError(/Keys received: items/);
  });

  it("fails loudly, naming keys and no values, when the response is not a list", () => {
    expect(() => toPlanList({ message: "secret-value" }, undefined, 20)).toThrowError(/Keys received: message/);
    expect(() => toPlanList({ message: "secret-value" }, undefined, 20)).not.toThrowError(/secret-value/);
  });

  it("fails the whole call when one row is unreadable, rather than returning the rest", () => {
    // Deliberate; see `toPlanList`. One bad row among hundreds is drift, and a
    // partial answer would hide it.
    const rows = [plan("u-1", "USER_OWN"), { name: "no id" }, plan("u-2", "USER_OWN")];

    expect(() => toPlanList(rows, undefined, 20)).toThrowError(/Keys received: name/);
  });
});

describe("listPlansInput", () => {
  it("defaults the limit to 20, caps it and accepts only the known groups", () => {
    expect(listPlansInput.parse({}).limit).toBe(20);
    expect(() => listPlansInput.parse({ limit: 101 })).toThrow();
    expect(() => listPlansInput.parse({ limit: 0 })).toThrow();
    expect(listPlansInput.parse({ groupType: "USER_OWN" }).groupType).toBe("USER_OWN");
    expect(() => listPlansInput.parse({ groupType: "SEASONAL" })).toThrow();
  });
});

describe("list_plans", () => {
  function session(payload: unknown): { session: DuinSession; requestJson: ReturnType<typeof vi.fn> } {
    const requestJson = vi.fn().mockResolvedValue(payload);
    const fake = {
      egymHttp: { requestJson },
      auth: { token: vi.fn().mockResolvedValue({ gymLocationId: "club-9" }) },
    } as unknown as DuinSession;
    return { session: fake, requestJson };
  }

  it("asks eGym for the plans at the member's own gym", async () => {
    const { session: fake, requestJson } = session([]);

    await listPlans.execute(fake, listPlansInput.parse({}), {} as never);

    expect(requestJson).toHaveBeenCalledWith("/mwa/api/workouts/v1.1/available-plans", {
      query: { gymLocationId: "club-9", measurementSystem: "METRIC", locale: "es-ES" },
    });
  });

  it("forwards the caller's filter and limit and returns what the mapping produced", async () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, n) => plan(`u-${n}`, "USER_OWN")),
      ...Array.from({ length: 6 }, (_, n) => plan(`b-${n}`, "BRAND_SPECIFIC")),
    ];
    const { session: fake } = session(rows);
    const input = listPlansInput.parse({ groupType: "USER_OWN", limit: 4 });

    const result = await listPlans.execute(fake, input, {} as never);

    expect(result).toEqual(toPlanList(rows, "USER_OWN", 4));
    expect(result).toMatchObject({ total: 6, returned: 4, truncated: true });
  });

  it("is read-only, declares no third-party data and is not cached", () => {
    expect(listPlans.readOnly).toBe(true);
    expect(listPlans.thirdPartyData).toBeUndefined();
    expect(listPlans.cacheTtlMs).toBeUndefined();
  });
});
