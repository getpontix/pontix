import { PontixError, upstreamChanged, z } from "@pontix/core/adapter";
import { fetchAvailablePlans } from "./available-plans.js";
import { ADAPTER_ID } from "./mappers.js";
import type { PlanDetail } from "./shapes.js";
import type { DuinSession } from "./session.js";
import { findPlanRow, toPlanDetail } from "./tools/get-plan.js";

/**
 * What the three write tools have in common: they all rewrite one plan.
 *
 * The service has no add, remove or change call. Editing is one
 * `POST /mwa/api/workouts/v1.0/personal-plans/{planId}` that REPLACES the whole
 * plan with the `{ name, exercises[] }` it is given (captured from the app on
 * 2026-11-19), so every change is: read the plan, apply it to the list, send
 * the list back, read the plan again.
 */

/** One set as a caller states it: reps with an optional weight, or a duration. */
const repSet = z
  .object({
    reps: z.number().int().min(1).max(999).describe("Repetitions."),
    weightKg: z.number().min(0).max(1000).optional().describe("Weight in kg. Omit for bodyweight (sent as 0)."),
  })
  .strict();

const timeSet = z
  .object({
    durationSeconds: z.number().int().min(1).max(86_400).describe("Duration in seconds, for a timed or cardio set."),
  })
  .strict();

export const setInput = z.union([repSet, timeSet]);

/** The `sets` argument shared by `add_plan_exercise` and `set_plan_exercise_sets`. */
export const setsInput = z
  .array(setInput)
  .min(1)
  .max(20)
  .describe(
    "The sets, in order. Each is either { reps, weightKg? } for a strength exercise or { durationSeconds } for a timed one.",
  );

export type SetInput = z.infer<typeof setInput>;

/** An exercise as the service takes it. Existing ones keep every field of their sets. */
export interface PlanBodyExercise {
  id: number | string;
  activityId: number;
  sets: unknown[];
}

export interface PlanBody {
  name: string;
  exercises: PlanBodyExercise[];
}

/**
 * A set as the app sent it for an exercise it had just added: the type and the
 * one or two values, nothing else (the app also sent `pristineSet` and `isDone`
 * flags, which are editor state and are not needed).
 */
export function newSet(input: SetInput): Record<string, unknown> {
  return "durationSeconds" in input
    ? { setType: "TIME_BASED", duration: input.durationSeconds }
    : { setType: "REP_BASED", numberOfReps: input.reps, weight: input.weightKg ?? 0 };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * A set as the service accepts it back.
 *
 * The service reads a strength set without a weight as `weight: null` but
 * refuses to take `null` back (400 `weight-empty`, seen live 2026-11-19); the
 * app sends `0` there, and the service reads that back as `null` again. Every
 * other field goes back as read.
 */
function writableSet(raw: unknown): unknown {
  const set = record(raw);
  if (set?.["setType"] === "REP_BASED" && set["weight"] === null) return { ...set, weight: 0 };
  return raw;
}

/**
 * The body that would leave this plan exactly as it is.
 *
 * Built from the raw upstream row, not from the tool's summary, because the
 * summary drops fields (distance, speed, incline, recovery time...) and sending
 * it back would silently erase them. Each exercise is reduced to the three keys
 * the app sent (`id`, `activityId`, `sets`): the rest of a planned exercise is
 * the catalogue activity, notes and equipment, which the service owns. The sets
 * are passed through, null fields included, so what was read is what is
 * written, with one exception the service forces (see `writableSet`); no field
 * this adapter does not understand is dropped.
 */
export function bodyFromRow(row: Record<string, unknown>): PlanBody {
  const name = row["name"];
  const planned = row["plannedExercises"];
  if (typeof name !== "string" || !Array.isArray(planned)) {
    throw upstreamChanged(ADAPTER_ID, "A plan", row);
  }
  const exercises = planned.map((raw): PlanBodyExercise => {
    const exercise = record(raw);
    const id = exercise?.["id"];
    const activityId = record(exercise?.["activity"])?.["activityId"];
    const sets = exercise?.["sets"];
    if (
      (typeof id !== "number" && typeof id !== "string") ||
      id === "" ||
      typeof activityId !== "number" ||
      !Array.isArray(sets)
    ) {
      throw upstreamChanged(ADAPTER_ID, "A planned exercise", raw);
    }
    return { id, activityId, sets: sets.map(writableSet) };
  });
  return { name, exercises };
}

/** The error for an exercise id that is not in the plan, before anything is sent. */
export function unknownExercise(plannedExerciseId: string, planId: string): PontixError {
  return new PontixError(
    "invalid_input",
    `Plan ${planId} has no exercise with plannedExerciseId "${plannedExerciseId}". Use duin_get_plan to see its plannedExerciseId values.`,
    { adapterId: ADAPTER_ID },
  );
}

/**
 * Reads the plan, lets `change` edit the body, sends it and reads the plan back.
 *
 * Refuses before sending anything when the plan is unknown or is not one the
 * member may edit (`editable` must be exactly `true`: null means the service did
 * not say, and a rewrite is not worth a guess). The answer to the POST is an
 * empty `200`, so it goes through `request`, which does not parse the body.
 * The re-read is what the caller sees, so a change the service ignored shows.
 */
export async function editPlan(
  session: DuinSession,
  planId: string,
  change: (body: PlanBody) => PlanBody,
): Promise<PlanDetail> {
  const before = await fetchAvailablePlans(session);
  const row = findPlanRow(before, planId);
  if (row["editable"] !== true) {
    throw new PontixError(
      "not_supported",
      `Plan ${planId} cannot be edited: the service does not mark it editable (only your own plans are; a trainer's and the gym's are not). Nothing was changed.`,
      { adapterId: ADAPTER_ID },
    );
  }
  const body = change(bodyFromRow(row));
  await session.egymHttp.request(`/mwa/api/workouts/v1.0/personal-plans/${encodeURIComponent(planId)}`, {
    method: "POST",
    query: { measurementSystem: "METRIC" },
    body,
  });
  return toPlanDetail(await fetchAvailablePlans(session), planId);
}
