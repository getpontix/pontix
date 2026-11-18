import { z } from "@pontix/core/adapter";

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
 *
 * No `id` and no `duration`: the live response has neither at workout level.
 * A workout is identified by its date and plan, and a duration exists only per
 * exercise (a set's `duration` and the exercise `summary`), which this summary
 * does not open.
 */
export const workout = z.object({
  /**
   * Exactly as the service reports it: the gym-local wall clock with no
   * offset, such as `2026-11-16T19:08:17.216`. Read it together with
   * `timezone`; it is not a UTC instant.
   */
  completedAt: z.string().nullable(),
  /** The IANA zone `completedAt` is local to, such as `Europe/Madrid`. */
  timezone: z.string().nullable(),
  /**
   * The name of the plan the member trained, or null when there was none: a
   * session logged from a connected app (Apple Health, for one) carries no plan.
   */
  name: z.string().nullable(),
  /** `USER_OWN`, `TRAINER_ASSIGNED` or `BRAND_SPECIFIC` of that plan, as the service says; null with no plan. */
  planGroupType: z.string().nullable(),
  /** How many exercises the workout held; null when the entry does not list them. */
  exerciseCount: z.number().int().nullable(),
});

export const workoutList = z.object({
  /** The window that was asked for, as ISO instants. */
  window: z.object({ from: z.string(), to: z.string() }),
  /**
   * How many workouts fell inside the window, before `limit` was applied.
   *
   * The service paginates nothing and answers every entry in the window in one
   * response, so the tool is what bounds the output. Without this a model that sees twenty
   * rows cannot tell a member who trained twenty times from one who trained
   * five hundred.
   *
   * Counted here rather than taken from the response length, because nobody
   * has watched the service honour the window it was asked for. Reporting what
   * came back as what the window held would turn that mistake into a confident
   * wrong number.
   */
  total: z.number().int(),
  returned: z.number().int(),
  truncated: z.boolean(),
  /**
   * Entries whose `completedAt` could not be read as a date, and which are
   * therefore in neither count above.
   *
   * If the service ever sends a missing, malformed or non-date `completedAt`
   * (epoch numbers, say), this is where that shows up instead of the tool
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

/**
 * One plan, summarised.
 *
 * Enough to answer "which plans do I have" and "how big is it". The embedded
 * activities are what make the response about 1.3 MB, and the sets are per-exercise
 * detail, so neither is here: a tool that is asked for a plan's exercises can
 * fetch them.
 */
export const plan = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /**
   * `USER_OWN`, `TRAINER_ASSIGNED` or `BRAND_SPECIFIC` as recorded. A plain
   * string rather than an enum: a fourth value from the service should reach
   * the model, not fail the whole list.
   */
  groupType: z.string().nullable(),
  /** `MANUAL_INPUT` or `HISTORIC` as recorded; the same reasoning as `groupType`. */
  exerciseValueSource: z.string().nullable(),
  /**
   * Whether the service says the member may change this plan, and whether they
   * may remove it.
   *
   * Null is a third answer and not a no: it means the service did not say. A
   * plan the member cannot edit and a plan nobody asked about lead somewhere
   * different, so they are not collapsed.
   */
  editable: z.boolean().nullable(),
  deletable: z.boolean().nullable(),
  /** How many exercises the plan holds; null when the entry does not list them. */
  exerciseCount: z.number().int().nullable(),
});

export const planList = z.object({
  /** How many plans matched the filter, before `limit` was applied. */
  total: z.number().int(),
  returned: z.number().int(),
  truncated: z.boolean(),
  /**
   * How many plans the service sent in each group, whatever the filter.
   *
   * So "you have 3 of your own and the gym offers 180" can be said without
   * 180 rows. `other` holds plans with no `groupType` or one that is not
   * among the three recorded: above zero means the service has a group this
   * code does not know.
   */
  groups: z.object({
    USER_OWN: z.number().int(),
    TRAINER_ASSIGNED: z.number().int(),
    BRAND_SPECIFIC: z.number().int(),
    other: z.number().int(),
  }),
  /** The member's own plans first, then trainer-assigned, then the gym's catalogue. */
  plans: z.array(plan),
});

export type Plan = z.infer<typeof plan>;
export type PlanList = z.infer<typeof planList>;

/**
 * One catalogue activity, summarised.
 *
 * Enough to find an activity and its id, and no more. The catalogue row also
 * carries localized `name`/`description`/`synonyms` maps, `muscleMapping`,
 * `images[]`, `videos[]` and `equipmentsV2[]`; none of it is here, for the same
 * reason `plan` drops its embedded activities. A tool that is asked for one
 * activity can fetch the rest.
 */
export const activity = z.object({
  /** `activityId` upstream, an integer there; it is a string here, like every id this connector returns. */
  id: z.string(),
  /** In the first language the service published, Spanish preferred. Null when none came. */
  name: z.string().nullable(),
  /**
   * What the service calls this activity's `category`: `WEIGHT_MACHINE_BASED`,
   * `EGYM_MACHINE`, `FREE_WEIGHTS`, `BODY_WEIGHT_BASED`, `FITNESS_CLASS`, `SPORT`,
   * `STRETCHING`, `ELLIPTICAL`, `TREADMILL` or `BIKES`, as recorded.
   *
   * **Not the `category` the search filters by.** That one is `STRENGTH`,
   * `COORDINATION`, `MOBILITY` or `FITNESS_CLASS`; both are the service's own
   * words for two different things. A row read back as `FREE_WEIGHTS` from a
   * search filtered by `STRENGTH` is the filter working, not being ignored.
   * Kept under the service's name so a recorded field is not renamed out of
   * sight of where it came from. A plain string, not an enum: a new value
   * should reach the model, not fail the whole list.
   */
  category: z.string().nullable(),
  difficulty: z.string().nullable(),
  /** The metabolic equivalent the service reports for the activity. */
  met: z.number().nullable(),
});

export const activityList = z.object({
  /**
   * The page the service says it answered, not the page that was asked for, so
   * a mismatch shows instead of being assumed away. When the response carries
   * no page the requested one stands in, because there is nothing else to say.
   */
  page: z.number().int(),
  /**
   * How many activities match the search, across all pages, as the service
   * counts them. Null when the response carried no count: `returned` would
   * turn a missing total into a confident wrong one.
   */
  total: z.number().int().nullable(),
  returned: z.number().int(),
  /**
   * Whether the service offered a next page, and only that: it is its own
   * next-page token, never arithmetic over `total`.
   *
   * Which means it can be false while `total` is far above the rows in hand —
   * and that is the ordinary last page of a large result, not a fault. The
   * reasoning, and what the connector gives up by not inferring more, is on
   * `toActivityList`.
   */
  hasMore: z.boolean(),
  activities: z.array(activity),
});

export type Activity = z.infer<typeof activity>;
export type ActivityList = z.infer<typeof activityList>;

/**
 * One set of a planned exercise. Fields the service left null are absent, so a
 * cardio set reads `{ type: "TIME_BASED", durationSeconds: 300 }` and not a row
 * of nulls.
 */
export const plannedSet = z.object({
  /** `REP_BASED` or `TIME_BASED` as recorded; a plain string so a new kind reaches the model. */
  type: z.string().nullable(),
  reps: z.number().optional(),
  durationSeconds: z.number().optional(),
  /** Kilograms: the plans call asks for `measurementSystem=METRIC`. */
  weightKg: z.number().optional(),
});

export const plannedExercise = z.object({
  /** The entry of this exercise in this plan (`plannedExercises[].id`), not the catalogue id. */
  plannedExerciseId: z.string(),
  /** The catalogue id, the one `duin_search_activities` returns as `id`. */
  activityId: z.string(),
  /** Spanish, then English, then any language the service sent. */
  name: z.string().nullable(),
  /** The activity's own `category`, such as `TREADMILL` or `EGYM_MACHINE`. */
  category: z.string().nullable(),
  /** The (at most) three muscles the activity loads most, strongest first. */
  primaryMuscles: z.array(z.string()),
  sets: z.array(plannedSet),
});

export const planDetail = z.object({
  id: z.string(),
  name: z.string().nullable(),
  groupType: z.string().nullable(),
  editable: z.boolean().nullable(),
  deletable: z.boolean().nullable(),
  exercises: z.array(plannedExercise),
});

export type PlannedSet = z.infer<typeof plannedSet>;
export type PlannedExercise = z.infer<typeof plannedExercise>;
export type PlanDetail = z.infer<typeof planDetail>;
