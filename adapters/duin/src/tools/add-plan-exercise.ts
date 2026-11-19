import { defineTool, z } from "@pontix/core/adapter";
import { editPlan, newSet, setsInput } from "../plan-edit.js";
import type { DuinSession } from "../session.js";

export const addPlanExerciseInput = z.object({
  planId: z.string().min(1).describe("The plan's id, from `duin_list_plans`. It must be one of your own (editable) plans."),
  activityId: z
    .number()
    .int()
    .positive()
    .describe("The catalogue activity to add: the `id` `duin_search_activities` returns, as a number."),
  sets: setsInput,
});

/**
 * Adds an exercise at the end of an own plan.
 *
 * The service has no per-exercise call, so the whole plan is read, extended and
 * sent back (see `editPlan`). The new exercise needs an id the service has not
 * issued yet; the app made one from the clock in milliseconds, so this does too,
 * moved forward if it happens to collide with an existing exercise.
 */
export const addPlanExercise = defineTool<DuinSession, typeof addPlanExerciseInput>({
  name: "add_plan_exercise",
  description:
    "WRITES to your DUIN account: adds one exercise (a catalogue activity) with the given sets at the end of one of your own training plans. " +
    "The service has no per-exercise call, so the whole plan is read and then REWRITTEN with the new exercise appended; other exercises and sets are sent back as they were read. " +
    "Refused, with nothing sent, when the plan is not editable (a trainer's or the gym's plan). Sets are { reps, weightKg? } or { durationSeconds }. " +
    "Returns the plan as `duin_get_plan` does, read again after the change.",
  descriptions: {
    es:
      "ESCRIBE en tu cuenta de DUIN: añade un ejercicio (una actividad del catálogo) con las series indicadas al final de uno de tus planes de entrenamiento. " +
      "El servicio no tiene una llamada por ejercicio, así que se lee el plan completo y se REESCRIBE con el ejercicio nuevo al final; los demás ejercicios y series se reenvían tal como se leyeron. " +
      "Se rechaza, sin enviar nada, si el plan no es editable (los de un entrenador o del gimnasio). Las series son { reps, weightKg? } o { durationSeconds }. " +
      "Devuelve el plan como `duin_get_plan`, leído de nuevo tras el cambio.",
  },
  input: addPlanExerciseInput,
  readOnly: false,
  async execute(session, input) {
    return editPlan(session, input.planId, (body) => {
      const taken = new Set(body.exercises.map((exercise) => String(exercise.id)));
      let id = Date.now();
      while (taken.has(String(id))) id += 1;
      return {
        ...body,
        exercises: [...body.exercises, { id, activityId: input.activityId, sets: input.sets.map(newSet) }],
      };
    });
  },
});
