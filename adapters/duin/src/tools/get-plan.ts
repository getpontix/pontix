import { PontixError, applyMapper, defineTool, upstreamChanged, z } from "@pontix/core/adapter";
import { fetchAvailablePlans } from "../available-plans.js";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { planDetail, type PlanDetail, type PlannedExercise, type PlannedSet } from "../shapes.js";
import type { DuinSession } from "../session.js";

export const getPlanInput = z.object({
  planId: z
    .string()
    .min(1)
    .describe("The plan's id, as `duin_list_plans` returns it. Digits only, such as 2000000000001."),
});

/** How many muscles to name per exercise. */
const MAIN_MUSCLES = 3;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Reads a boolean off a raw row; see `flag` in `list-plans.ts` for why it is not a mapper. */
function flag(row: Record<string, unknown>, key: string): boolean | null {
  const value = row[key];
  return typeof value === "boolean" ? value : null;
}

/** The first language of a localized map when neither Spanish nor English came: any beats nothing. */
function anyName(names: unknown): string | null {
  const map = record(names);
  if (map === undefined) return null;
  for (const value of Object.values(map)) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

/**
 * The muscles the activity loads most, strongest first, at most three.
 *
 * Top three rather than a threshold: a threshold (say 80) leaves a machine
 * exercise whose best muscle scores 40 with no muscles at all. Ties keep a
 * stable order by name so the output does not depend on key order upstream.
 */
function mainMuscles(mapping: unknown): string[] {
  const map = record(mapping);
  if (map === undefined) return [];
  return Object.entries(map)
    .flatMap(([muscle, weight]) => {
      const value = finite(weight);
      return value === undefined ? [] : [{ muscle, value }];
    })
    .sort((a, b) => b.value - a.value || a.muscle.localeCompare(b.muscle))
    .slice(0, MAIN_MUSCLES)
    .map((entry) => entry.muscle);
}

/**
 * One set, without the fields the service sent as null.
 *
 * Distance, speed, incline, heart rate and recovery time are not returned: the
 * units of the first three were never confirmed, and the rest are not what
 * someone adjusting a plan asks about.
 */
function toSet(raw: unknown): PlannedSet {
  const set = record(raw) ?? {};
  const reps = finite(set["numberOfReps"]);
  const durationSeconds = finite(set["duration"]);
  const weightKg = finite(set["weight"]);
  return {
    type: typeof set["setType"] === "string" ? set["setType"] : null,
    ...(reps === undefined ? {} : { reps }),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    ...(weightKg === undefined ? {} : { weightKg }),
  };
}

function toExercise(raw: unknown): PlannedExercise {
  const row = record(raw);
  const activityRow = record(row?.["activity"]);
  if (row === undefined || activityRow === undefined) {
    throw upstreamChanged(ADAPTER_ID, "A planned exercise", raw);
  }
  // The `activity` mapper already reads the id, the category and the name in
  // Spanish, then English; only the "any language" fallback is computed here.
  const mapped = applyMapper(MAPPERS, "activity", activityRow, ADAPTER_ID);
  const id = row["id"];
  const sets = row["sets"];
  return {
    plannedExerciseId: typeof id === "number" || typeof id === "string" ? String(id) : "",
    activityId: String(mapped["id"]),
    name: typeof mapped["name"] === "string" ? mapped["name"] : anyName(activityRow["name"]),
    category: typeof mapped["category"] === "string" ? mapped["category"] : null,
    primaryMuscles: mainMuscles(activityRow["muscleMapping"]),
    sets: Array.isArray(sets) ? sets.map(toSet) : [],
  };
}

/**
 * The raw row of one plan in the available-plans response.
 *
 * The id is compared as text: the service sends it as a number and the tools
 * return it as a string, so a caller passing back what `list_plans` gave works.
 * An unknown id is `invalid_input`, since the error code set has no not-found.
 * Shared with the write tools, which build the request body from this row.
 */
export function findPlanRow(payload: unknown, planId: string): Record<string, unknown> {
  if (!Array.isArray(payload)) {
    throw upstreamChanged(ADAPTER_ID, "The available plans response", payload);
  }
  const row = payload.find((entry) => {
    const id = record(entry)?.["id"];
    return (typeof id === "number" || typeof id === "string") && String(id) === planId;
  });
  if (row === undefined) {
    throw new PontixError(
      "invalid_input",
      `No plan with id "${planId}" among the plans this member can see. Use duin_list_plans to find a valid id.`,
      { adapterId: ADAPTER_ID },
    );
  }
  return record(row) as Record<string, unknown>;
}

/** One plan out of the available-plans response, with its exercises and sets. */
export function toPlanDetail(payload: unknown, planId: string): PlanDetail {
  const raw = findPlanRow(payload, planId);
  const header = applyMapper(MAPPERS, "plan", raw, ADAPTER_ID);
  const exercises = raw["plannedExercises"];
  return planDetail.parse({
    id: header["id"],
    name: header["name"],
    groupType: header["groupType"],
    editable: flag(raw, "editable"),
    deletable: flag(raw, "deletable"),
    exercises: Array.isArray(exercises) ? exercises.map(toExercise) : [],
  });
}

export const getPlan = defineTool<DuinSession, typeof getPlanInput>({
  name: "get_plan",
  description:
    "Read one training plan with its exercises: for each, its name, the catalogue activity id, its category, the main muscles it works and its sets " +
    "(type REP_BASED or TIME_BASED, reps, duration in seconds, weight in kg; fields the service left empty are omitted). " +
    "Also says whether the plan is editable and deletable. Takes the plan id from `duin_list_plans`. " +
    "It carries no descriptions, images or videos.",
  descriptions: {
    es:
      "Lee un plan de entrenamiento con sus ejercicios: de cada uno, el nombre, el id de la actividad del catálogo, su categoría, los músculos principales que trabaja y sus series " +
      "(tipo REP_BASED o TIME_BASED, repeticiones, duración en segundos, peso en kg; se omiten los campos que el servicio dejó vacíos). " +
      "También indica si el plan es editable y eliminable. Recibe el id del plan de `duin_list_plans`. " +
      "No incluye descripciones, imágenes ni vídeos.",
  },
  input: getPlanInput,
  readOnly: true,
  // No cache, like `list_plans`: the member's own plans change.
  async execute(session, input) {
    return toPlanDetail(await fetchAvailablePlans(session), input.planId);
  },
});
