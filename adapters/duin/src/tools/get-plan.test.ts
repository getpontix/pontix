import { describe, expect, it, vi } from "vitest";
import { getPlan, getPlanInput, toPlanDetail } from "./get-plan.js";
import plansFixture from "../__fixtures__/plans.capture.json" with { type: "json" };
import type { DuinSession } from "../session.js";

/** A planned exercise with only what these tests vary; the keys are the capture's. */
const exercise = (activity: Record<string, unknown>, sets: unknown[] = []): Record<string, unknown> => ({
  id: 7001,
  activity: { activityId: 11, category: "FREE_WEIGHTS", muscleMapping: {}, name: { es: "Remo" }, ...activity },
  sets,
});

const plan = (exercises: unknown[]): Record<string, unknown> => ({
  id: 5001,
  name: "Synthetic",
  groupType: "USER_OWN",
  editable: true,
  deletable: false,
  plannedExercises: exercises,
});

describe("toPlanDetail against a live response", () => {
  // `plans.capture.json` is the scrubbed v1.1 available-plans response.
  it("reads the exercises of the member's own plan, with sets and main muscles", () => {
    const detail = toPlanDetail(plansFixture, "9000000000001");

    expect(detail).toEqual({
      id: "9000000000001",
      name: "Full Body A",
      groupType: "USER_OWN",
      editable: true,
      deletable: true,
      exercises: [
        {
          plannedExerciseId: "9000000000002",
          activityId: "2",
          name: "Correr en la cinta",
          category: "TREADMILL",
          primaryMuscles: ["GASTROCNEMIUS", "RECTUS_FEMORIS", "SOLEUS"],
          sets: [{ type: "TIME_BASED", durationSeconds: 300 }],
        },
        {
          plannedExerciseId: "9000000000003",
          activityId: "581",
          name: "EGYM Prensa de piernas",
          category: "EGYM_MACHINE",
          primaryMuscles: ["RECTUS_FEMORIS", "GASTROCNEMIUS", "SOLEUS"],
          sets: [
            { type: "REP_BASED", reps: 12, durationSeconds: 32 },
            { type: "REP_BASED", reps: 12, durationSeconds: 33 },
          ],
        },
      ],
    });
  });

  it("leaves descriptions, images and owner ids out", () => {
    const out = JSON.stringify(toPlanDetail(plansFixture, "9000000000001"));

    for (const leaked of ["cdn.example", "00000000-0000", "description", "synonyms", "Treadmill"]) {
      expect(out).not.toContain(leaked);
    }
  });

  it("reports a plan the member cannot edit as such", () => {
    expect(toPlanDetail(plansFixture, "9000000000004")).toMatchObject({ editable: false, deletable: false });
  });
});

describe("toPlanDetail", () => {
  it("keeps weight and reps on a strength set and drops what is null", () => {
    const set = { setType: "REP_BASED", numberOfReps: 8, weight: 42.5, duration: null, distance: null, speed: null };
    const detail = toPlanDetail([plan([exercise({}, [set])])], "5001");

    expect(detail.exercises[0]?.sets).toEqual([{ type: "REP_BASED", reps: 8, weightKg: 42.5 }]);
  });

  it("reads a TIME_BASED cardio set as a duration only", () => {
    const set = { setType: "TIME_BASED", numberOfReps: null, weight: null, duration: 600, distance: 2000, incline: 1 };
    const detail = toPlanDetail([plan([exercise({ category: "TREADMILL" }, [set])])], "5001");

    expect(detail.exercises[0]?.sets).toEqual([{ type: "TIME_BASED", durationSeconds: 600 }]);
  });

  it("names the three strongest muscles, strongest first", () => {
    const muscleMapping = { A: 10, B: 90, C: 50, D: 70, E: 50 };
    const detail = toPlanDetail([plan([exercise({ muscleMapping })])], "5001");

    expect(detail.exercises[0]?.primaryMuscles).toEqual(["B", "D", "C"]);
  });

  it("prefers Spanish, falls back to English, then to any language", () => {
    const names = [{ es: "Remo", en: "Row" }, { en: "Row", de: "Rudern" }, { de: "Rudern" }];
    const detail = toPlanDetail([plan(names.map((name) => exercise({ name })))], "5001");

    expect(detail.exercises.map((e) => e.name)).toEqual(["Remo", "Row", "Rudern"]);
  });

  it("gives a null name when the activity has none", () => {
    expect(toPlanDetail([plan([exercise({ name: {} })])], "5001").exercises[0]?.name).toBeNull();
  });

  it("matches the id as text, so the string list_plans returned works", () => {
    expect(toPlanDetail([plan([])], "5001").id).toBe("5001");
  });

  it("reports an empty plan as no exercises", () => {
    expect(toPlanDetail([plan([])], "5001").exercises).toEqual([]);
  });

  it("refuses an unknown id with a message that points at list_plans", () => {
    expect(() => toPlanDetail([plan([])], "404")).toThrowError(/No plan with id "404".*duin_list_plans/);
    expect(() => toPlanDetail([plan([])], "404")).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });

  it("fails loudly, naming keys and no values, when the response is not a list", () => {
    expect(() => toPlanDetail({ message: "secret-value" }, "1")).toThrowError(/Keys received: message/);
    expect(() => toPlanDetail({ message: "secret-value" }, "1")).not.toThrowError(/secret-value/);
  });

  it("fails when an exercise has no activity, rather than returning half a plan", () => {
    expect(() => toPlanDetail([plan([{ id: 1, sets: [] }])], "5001")).toThrowError(/Keys received: id, sets/);
  });
});

describe("getPlanInput", () => {
  it("requires a non-empty planId", () => {
    expect(getPlanInput.parse({ planId: "1" }).planId).toBe("1");
    expect(() => getPlanInput.parse({})).toThrow();
    expect(() => getPlanInput.parse({ planId: "" })).toThrow();
  });
});

describe("get_plan", () => {
  it("asks for the same plans call as list_plans and returns the plan asked for", async () => {
    const requestJson = vi.fn().mockResolvedValue(plansFixture);
    const session = {
      egymHttp: { requestJson },
      auth: { token: vi.fn().mockResolvedValue({ gymLocationId: "club-9" }) },
    } as unknown as DuinSession;

    const result = await getPlan.execute(session, getPlanInput.parse({ planId: "9000000000001" }), {} as never);

    expect(requestJson).toHaveBeenCalledWith("/mwa/api/workouts/v1.1/available-plans", {
      query: { gymLocationId: "club-9", measurementSystem: "METRIC", locale: "es-ES" },
    });
    expect(result).toEqual(toPlanDetail(plansFixture, "9000000000001"));
  });

  it("is read-only, declares no third-party data and is not cached", () => {
    expect(getPlan.readOnly).toBe(true);
    expect(getPlan.thirdPartyData).toBeUndefined();
    expect(getPlan.cacheTtlMs).toBeUndefined();
  });
});
