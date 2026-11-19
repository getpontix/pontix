import { afterEach, describe, expect, it, vi } from "vitest";
import { addPlanExercise, addPlanExerciseInput } from "./add-plan-exercise.js";
import { removePlanExercise, removePlanExerciseInput } from "./remove-plan-exercise.js";
import { setPlanExerciseSets, setPlanExerciseSetsInput } from "./set-plan-exercise-sets.js";
import { bodyFromRow } from "../plan-edit.js";
import { findPlanRow, toPlanDetail } from "./get-plan.js";
import plansFixture from "../__fixtures__/plans.capture.json" with { type: "json" };
import requestFixture from "../__fixtures__/plan-edit.request.capture.json" with { type: "json" };
import type { DuinSession } from "../session.js";

const OWN = "9000000000001";
const NOT_MINE = "9000000000004";
const CTX = {} as never;

/** A session whose plan reads answer from `plans` and whose POSTs are recorded. */
function fake(plans: unknown = plansFixture) {
  const requestJson = vi.fn().mockResolvedValue(plans);
  const request = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  const session = {
    egymHttp: { requestJson, request },
    auth: { token: vi.fn().mockResolvedValue({ gymLocationId: "club-9" }) },
  } as unknown as DuinSession;
  return { session, request, requestJson };
}

const sentBody = (request: ReturnType<typeof vi.fn>): { name: string; exercises: Record<string, unknown>[] } =>
  request.mock.calls[0]?.[1].body;

afterEach(() => vi.useRealTimers());

describe("the body built from the upstream plan", () => {
  it("round-trips the untouched plan exactly as the app sent it", () => {
    expect(bodyFromRow(findPlanRow(plansFixture, OWN))).toEqual(requestFixture);
  });

  it("passes set objects through with every field, nulls included, except a strength set's null weight", () => {
    const row = findPlanRow(plansFixture, OWN);
    // The service refuses `weight: null` on a REP_BASED set (400 weight-empty)
    // and the app sends 0 there; nothing else is changed.
    const expected = (row["plannedExercises"] as { sets: Record<string, unknown>[] }[]).map((exercise) =>
      exercise.sets.map((set) => (set["setType"] === "REP_BASED" && set["weight"] === null ? { ...set, weight: 0 } : set)),
    );

    expect(bodyFromRow(row).exercises.map((exercise) => exercise.sets)).toEqual(expected);
  });

  it("sends 0 for a strength set read with a null weight, and keeps a timed set's null weight", () => {
    const sets = bodyFromRow(findPlanRow(plansFixture, OWN)).exercises.flatMap(
      (exercise) => exercise.sets as Record<string, unknown>[],
    );
    const strength = sets.filter((set) => set["setType"] === "REP_BASED");
    const timed = sets.filter((set) => set["setType"] === "TIME_BASED");

    expect(strength.length).toBeGreaterThan(0);
    expect(timed.length).toBeGreaterThan(0);
    for (const set of strength) expect(set["weight"]).not.toBeNull();
    for (const set of timed) expect(set["weight"]).toBeNull();
  });
});

describe("add_plan_exercise", () => {
  it("appends the exercise with a numeric client id and sends the rest unchanged", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_763_550_000_000);
    const { session, request, requestJson } = fake();

    const result = await addPlanExercise.execute(
      session,
      addPlanExerciseInput.parse({ planId: OWN, activityId: 2530, sets: [{ reps: 15, weightKg: 50 }, { reps: 15 }] }),
      CTX,
    );

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(`/mwa/api/workouts/v1.0/personal-plans/${OWN}`, {
      method: "POST",
      query: { measurementSystem: "METRIC" },
      body: expect.anything(),
    });
    const body = sentBody(request);
    expect(body.name).toBe(requestFixture.name);
    expect(body.exercises.slice(0, 2)).toEqual(requestFixture.exercises);
    expect(body.exercises[2]).toEqual({
      id: 1_763_550_000_000,
      activityId: 2530,
      sets: [
        { setType: "REP_BASED", numberOfReps: 15, weight: 50 },
        { setType: "REP_BASED", numberOfReps: 15, weight: 0 },
      ],
    });
    expect(body.exercises).toHaveLength(3);
    // The answer is the plan read again, in `duin_get_plan`'s shape.
    expect(requestJson).toHaveBeenCalledTimes(2);
    expect(result).toEqual(toPlanDetail(plansFixture, OWN));
  });

  it("sends a timed set as TIME_BASED with its duration", async () => {
    const { session, request } = fake();

    await addPlanExercise.execute(
      session,
      addPlanExerciseInput.parse({ planId: OWN, activityId: 2, sets: [{ durationSeconds: 600 }] }),
      CTX,
    );

    expect(sentBody(request).exercises[2]?.["sets"]).toEqual([{ setType: "TIME_BASED", duration: 600 }]);
  });

  it("moves the client id forward when it collides with an existing exercise", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(9_000_000_000_002);
    const { session, request } = fake();

    await addPlanExercise.execute(
      session,
      addPlanExerciseInput.parse({ planId: OWN, activityId: 2, sets: [{ reps: 1 }] }),
      CTX,
    );

    expect(sentBody(request).exercises[2]?.["id"]).toBe(9_000_000_000_004);
  });

  it("rejects a set that is neither reps nor a duration", () => {
    expect(() => addPlanExerciseInput.parse({ planId: OWN, activityId: 2, sets: [{ weightKg: 5 }] })).toThrow();
    expect(() => addPlanExerciseInput.parse({ planId: OWN, activityId: 2, sets: [] })).toThrow();
  });
});

describe("remove_plan_exercise", () => {
  it("drops exactly the named exercise and keeps the other as read", async () => {
    const { session, request } = fake();

    await removePlanExercise.execute(
      session,
      removePlanExerciseInput.parse({ planId: OWN, plannedExerciseId: "9000000000002" }),
      CTX,
    );

    expect(sentBody(request).exercises).toEqual([requestFixture.exercises[1]]);
  });

  it("refuses an unknown plannedExerciseId before any POST", async () => {
    const { session, request } = fake();

    await expect(
      removePlanExercise.execute(session, removePlanExerciseInput.parse({ planId: OWN, plannedExerciseId: "1" }), CTX),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("set_plan_exercise_sets", () => {
  it("replaces only the target's sets", async () => {
    const { session, request } = fake();

    await setPlanExerciseSets.execute(
      session,
      setPlanExerciseSetsInput.parse({
        planId: OWN,
        plannedExerciseId: "9000000000003",
        sets: [{ reps: 8, weightKg: 40 }],
      }),
      CTX,
    );

    const body = sentBody(request);
    expect(body.exercises[0]).toEqual(requestFixture.exercises[0]);
    expect(body.exercises[1]).toEqual({
      id: 9000000000003,
      activityId: 581,
      sets: [{ setType: "REP_BASED", numberOfReps: 8, weight: 40 }],
    });
  });

  it("refuses an unknown plannedExerciseId before any POST", async () => {
    const { session, request } = fake();

    await expect(
      setPlanExerciseSets.execute(
        session,
        setPlanExerciseSetsInput.parse({ planId: OWN, plannedExerciseId: "1", sets: [{ reps: 1 }] }),
        CTX,
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(request).not.toHaveBeenCalled();
  });
});

describe.each([
  ["add_plan_exercise", () => addPlanExercise, { activityId: 2, sets: [{ reps: 1 }] }],
  ["remove_plan_exercise", () => removePlanExercise, { plannedExerciseId: "9000000000003" }],
  ["set_plan_exercise_sets", () => setPlanExerciseSets, { plannedExerciseId: "9000000000003", sets: [{ reps: 1 }] }],
] as const)("%s guards", (_name, tool, extra) => {
  // The three tools share one input shape per field, so the guards are checked
  // through each tool's own schema.
  const run = (planId: string, session: DuinSession) => {
    const t = tool() as unknown as {
      input: { parse(v: unknown): unknown };
      execute(s: DuinSession, i: unknown, c: never): Promise<unknown>;
    };
    return t.execute(session, t.input.parse({ planId, ...extra }), CTX);
  };

  it("refuses a plan that is not editable, before any POST", async () => {
    const { session, request } = fake();

    await expect(run(NOT_MINE, session)).rejects.toMatchObject({ code: "not_supported" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses an unknown plan as invalid_input, before any POST", async () => {
    const { session, request } = fake();

    await expect(run("1", session)).rejects.toMatchObject({ code: "invalid_input" });
    expect(request).not.toHaveBeenCalled();
  });

  it("is a write tool", () => {
    expect(tool().readOnly).toBe(false);
    expect(tool().description).toMatch(/^WRITES/);
  });
});
