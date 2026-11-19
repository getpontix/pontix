import { defineTool, z } from "@pontix/core/adapter";
import { editPlan, unknownExercise } from "../plan-edit.js";
import type { DuinSession } from "../session.js";

export const removePlanExerciseInput = z.object({
  planId: z.string().min(1).describe("The plan's id, from `duin_list_plans`. It must be one of your own (editable) plans."),
  plannedExerciseId: z
    .string()
    .min(1)
    .describe("The exercise's entry in this plan: `plannedExerciseId` from `duin_get_plan`, not the catalogue activity id."),
});

export const removePlanExercise = defineTool<DuinSession, typeof removePlanExerciseInput>({
  name: "remove_plan_exercise",
  description:
    "WRITES to your DUIN account, and removes data: deletes one exercise, with its sets, from one of your own training plans. " +
    "The service has no per-exercise call, so the whole plan is read and then REWRITTEN without that exercise; the others are sent back as they were read. " +
    "Refused, with nothing sent, when the plan is not editable or has no exercise with that `plannedExerciseId`. " +
    "Returns the plan as `duin_get_plan` does, read again after the change.",
  descriptions: {
    es:
      "ESCRIBE en tu cuenta de DUIN y borra datos: elimina un ejercicio, con sus series, de uno de tus planes de entrenamiento. " +
      "El servicio no tiene una llamada por ejercicio, así que se lee el plan completo y se REESCRIBE sin ese ejercicio; los demás se reenvían tal como se leyeron. " +
      "Se rechaza, sin enviar nada, si el plan no es editable o no tiene ningún ejercicio con ese `plannedExerciseId`. " +
      "Devuelve el plan como `duin_get_plan`, leído de nuevo tras el cambio.",
  },
  input: removePlanExerciseInput,
  readOnly: false,
  async execute(session, input) {
    return editPlan(session, input.planId, (body) => {
      const kept = body.exercises.filter((exercise) => String(exercise.id) !== input.plannedExerciseId);
      if (kept.length === body.exercises.length) throw unknownExercise(input.plannedExerciseId, input.planId);
      return { ...body, exercises: kept };
    });
  },
});
