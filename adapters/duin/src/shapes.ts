import { z } from "zod";

/**
 * What the tools return to the model.
 *
 * Ours, not DUIN's, and deliberately not data: a mapper may change where a value
 * is read from, never what a caller receives. Every mapped result is validated
 * against these.
 */

/**
 * One workout, summarised.
 *
 * Enough to answer "how often did I train" and "what did I do on Tuesday", and
 * no more. Sets, weights and heart rate are health data and belong to a tool
 * that is asked for them.
 */
export const workout = z.object({
  id: z.string(),
  /**
   * Exactly as the service reports it, with no zone or format guessed on our
   * side. Whether it is a UTC instant or a gym-local wall clock has not been
   * observed, so nothing here claims either.
   */
  completedAt: z.string().nullable(),
  /** The workout's own name or, failing that, its category. Null when neither came. */
  name: z.string().nullable(),
  /**
   * How long it took, as the service reports it. The unit has NOT been
   * confirmed: the capture records a `duration` on sets but not what it is
   * counted in, so a reader must not assume seconds.
   */
  duration: z.number().nullable(),
  /** How many exercises the workout held; null when the entry does not list them. */
  exerciseCount: z.number().int().nullable(),
});

export const workoutList = z.object({
  /** The window that was asked for, as ISO instants. */
  window: z.object({ from: z.string(), to: z.string() }),
  /**
   * How many workouts fell inside the window, before `limit` was applied.
   *
   * The service paginates nothing and answered 556 entries in one response, so
   * the tool is what bounds the output. Without this a model that sees twenty
   * rows cannot tell a member who trained twenty times from one who trained
   * five hundred.
   *
   * Counted here rather than taken from the response length, because the field
   * the window is matched on is still a guess and the service's own filtering
   * is unobserved. Reporting what came back as what the window held would turn
   * either mistake into a confident wrong number.
   */
  total: z.number().int(),
  returned: z.number().int(),
  truncated: z.boolean(),
  /**
   * Entries whose `completedAt` could not be read as a date, and which are
   * therefore in neither count above.
   *
   * The field name is unverified. If it is wrong, or holds epoch numbers
   * instead of a string, this is where that shows up instead of the tool
   * quietly sorting and truncating the wrong rows — so a model reading a
   * non-zero value here should say the dates could not be read rather than
   * answer "how often did I train".
   */
  undated: z.number().int(),
  /** Most recent first. */
  workouts: z.array(workout),
});

export type Workout = z.infer<typeof workout>;
export type WorkoutList = z.infer<typeof workoutList>;
