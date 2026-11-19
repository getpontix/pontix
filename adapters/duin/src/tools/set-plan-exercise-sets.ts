import { defineTool, z } from "@pontix/core/adapter";
import { editPlan, newSet, setsInput, unknownExercise } from "../plan-edit.js";
import type { DuinSession } from "../session.js";

export const setPlanExerciseSetsInput = z.object({
  planId: z.string().min(1).describe("The plan's id, from `duin_list_plans`. It must be one of your own (editable) plans."),
  plannedExerciseId: z
    .string()
    .min(1)
    .describe("The exercise's entry in this plan: `plannedExerciseId` from `duin_get_plan`, not the catalogue activity id."),
  sets: setsInput,
});

export const setPlanExerciseSets = defineTool<DuinSession, typeof setPlanExerciseSetsInput>({
  name: "set_plan_exercise_sets",
  description:
    "WRITES to your DUIN account: replaces ALL the sets of one exercise in one of your own training plans with the sets given " +
    "(the old sets are discarded, including fields this tool cannot express, such as recovery time). " +
    "The service has no per-exercise call, so the whole plan is read and then REWRITTEN; the other exercises are sent back as they were read. " +
    "Refused, with nothing sent, when the plan is not editable or has no exercise with that `plannedExerciseId`. " +
    "Sets are { reps, weightKg? } or { durationSeconds }. Returns the plan as `duin_get_plan` does, read again after the change.",
  descriptions: {
    es:
      "ESCRIBE en tu cuenta de DUIN: sustituye TODAS las series de un ejercicio de uno de tus planes de entrenamiento por las indicadas " +
      "(las antiguas se descartan, incluidos campos que esta herramienta no puede expresar, como el tiempo de recuperación). " +
      "El servicio no tiene una llamada por ejercicio, así que se lee el plan completo y se REESCRIBE; los demás ejercicios se reenvían tal como se leyeron. " +
      "Se rechaza, sin enviar nada, si el plan no es editable o no tiene ningún ejercicio con ese `plannedExerciseId`. " +
      "Las series son { reps, weightKg? } o { durationSeconds }. Devuelve el plan como `duin_get_plan`, leído de nuevo tras el cambio.",
  },
  input: setPlanExerciseSetsInput,
  readOnly: false,
  async execute(session, input) {
    return editPlan(session, input.planId, (body) => {
      if (!body.exercises.some((exercise) => String(exercise.id) === input.plannedExerciseId)) {
        throw unknownExercise(input.plannedExerciseId, input.planId);
      }
      return {
        ...body,
        exercises: body.exercises.map((exercise) =>
          String(exercise.id) === input.plannedExerciseId ? { ...exercise, sets: input.sets.map(newSet) } : exercise,
        ),
      };
    });
  },
});
