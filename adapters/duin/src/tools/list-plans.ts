import { applyMapper, defineTool, upstreamChanged, z } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { plan, planList, type PlanList } from "../shapes.js";
import type { DuinSession } from "../session.js";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/**
 * The member's own plans first, the gym's catalogue last.
 *
 * The order is the point: the brand catalogue can hold hundreds, and sorted
 * any other way it would push the few plans the member made past `limit`.
 */
const GROUP_ORDER = ["USER_OWN", "TRAINER_ASSIGNED", "BRAND_SPECIFIC"] as const;

export const listPlansInput = z.object({
  groupType: z
    .enum(GROUP_ORDER)
    .optional()
    .describe(
      "Only plans of this kind: USER_OWN (made by the member), TRAINER_ASSIGNED, or BRAND_SPECIFIC (the gym's catalogue). Omit it to get all, the member's own first.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`How many plans to return. At most ${MAX_LIMIT}. The result also says how many matched and how many each group holds.`),
});

type Input = z.infer<typeof listPlansInput>;

/** Position of a group in the output; anything unrecognised sorts after the three known ones. */
function rank(groupType: string | null): number {
  const at = GROUP_ORDER.findIndex((group) => group === groupType);
  return at === -1 ? GROUP_ORDER.length : at;
}

/**
 * A real boolean off a raw row, or null when the service did not send one.
 *
 * Read here and not in `mappers.json` because the mapper vocabulary has no
 * boolean coercion: `text` drops a boolean to null, and `present` answers true
 * for any key that exists, `false` included. Either would erase the one signal
 * these two fields carry (the member's own plans are `true`, the gym's and the
 * trainer's `false`), so they are passed to `applyMapper` as extras instead.
 */
function flag(row: unknown, key: string): boolean | null {
  if (typeof row !== "object" || row === null) return null;
  const value = (row as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : null;
}

/**
 * Ordering, counting, filtering and truncating are computed, so they live here
 * and not in `mappers.json`, as in `toWorkoutList`.
 *
 * **One unreadable row fails the whole call, on purpose.** `applyMapper` maps
 * rows atomically (`packages/core/src/mapper.ts`) and nothing here tolerates a
 * bad one. The rows come from one API through one code path, so one bad row
 * among hundreds is far less likely than every row being bad — and that is
 * drift, which must be loud. `upstreamChanged` already names the keys received.
 * Tolerating rows would hide exactly that case behind a partial answer. This
 * was weighed twice in review and decided; do not re-open it without a response
 * where some rows are unreadable and others are not.
 */
export function toPlanList(payload: unknown, filter: Input["groupType"], limit: number): PlanList {
  // The response is a bare array (live capture, 2026-11-17), so there is no
  // envelope to look through: anything else is drift, and says which keys came.
  if (!Array.isArray(payload)) {
    throw upstreamChanged(ADAPTER_ID, "The available plans response", payload);
  }
  const all = payload.map((row) =>
    plan.parse(
      applyMapper(MAPPERS, "plan", row, ADAPTER_ID, {
        editable: flag(row, "editable"),
        deletable: flag(row, "deletable"),
      }),
    ),
  );
  const groups = { USER_OWN: 0, TRAINER_ASSIGNED: 0, BRAND_SPECIFIC: 0, other: 0 };
  for (const entry of all) {
    const known = GROUP_ORDER.find((group) => group === entry.groupType);
    groups[known ?? "other"] += 1;
  }

  const matching = filter === undefined ? all : all.filter((entry) => entry.groupType === filter);
  // `Array.prototype.sort` is stable, so within a group the service's order
  // survives: nothing here knows a better one.
  const ordered = [...matching].sort((a, b) => rank(a.groupType) - rank(b.groupType));
  const shown = ordered.slice(0, limit);

  return planList.parse({
    total: matching.length,
    returned: shown.length,
    truncated: matching.length > shown.length,
    groups,
    plans: shown,
  });
}

export const listPlans = defineTool<DuinSession, typeof listPlansInput>({
  name: "list_plans",
  description:
    "List the training plans the signed-in member can start at their gym: their own, the ones a trainer assigned and the gym's catalogue. " +
    "Each has an id, a name, which kind it is (groupType), where its exercise values come from and how many exercises it holds. " +
    "The member's own plans come first. `total` is how many matched and `returned` how many you got, so say when it was truncated; " +
    "`groups` says how many plans each kind holds, so you can say how many are theirs without listing the catalogue. " +
    "It carries no exercises or sets: use it to find a plan, not to describe one.",
  descriptions: {
    es:
      "Lista los planes de entrenamiento que el socio con la sesión iniciada puede empezar en su gimnasio: los suyos, los que le ha asignado un entrenador y el catálogo del gimnasio. " +
      "Cada uno trae identificador, nombre, de qué tipo es (groupType), de dónde salen los valores de sus ejercicios y cuántos ejercicios tiene. " +
      "Los planes propios van primero. `total` es cuántos coinciden y `returned` cuántos se devolvieron, así que avisa cuando se haya truncado; " +
      "`groups` indica cuántos planes hay de cada tipo, para poder decir cuántos son propios sin listar el catálogo. " +
      "No incluye ejercicios ni series: sirve para encontrar un plan, no para describirlo.",
  },
  input: listPlansInput,
  readOnly: true,
  // No cache: the member may create a plan and ask about it straight away.
  async execute(session, input) {
    const { gymLocationId } = await session.auth.token();
    const payload = await session.egymHttp.requestJson<unknown>("/mwa/api/workouts/v1.1/available-plans", {
      query: {
        gymLocationId,
        // Copied from the capture, like the workouts call: METRIC is what a
        // Spanish gym reports in, and the locale picks which translation of a
        // name comes back.
        measurementSystem: "METRIC",
        locale: "es-ES",
      },
    });
    return toPlanList(payload, input.groupType, input.limit);
  },
});
