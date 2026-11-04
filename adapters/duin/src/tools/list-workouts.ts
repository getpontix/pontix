import { ConduitError, applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { workout, workoutList, type WorkoutList } from "../shapes.js";
import type { DuinSession } from "../session.js";

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const listWorkoutsInput = z.object({
  from: z
    .string()
    .optional()
    .describe(
      `Start of the window, as an ISO date (2026-10-01) or a datetime that names its offset (2026-10-01T08:00:00Z). A bare date means the start of that day in UTC. Defaults to ${DEFAULT_WINDOW_DAYS} days before \`to\`.`,
    ),
  to: z
    .string()
    .optional()
    .describe(
      "End of the window, as an ISO date or a datetime that names its offset. A bare date includes that whole day, in UTC. Defaults to now.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`How many workouts to return, most recent first. At most ${MAX_LIMIT}. The result also says how many the window held.`),
});

type Input = z.infer<typeof listWorkoutsInput>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * An ISO datetime that says which moment it means.
 *
 * The offset is required, not optional. `new Date("2026-10-01T08:00:00")` reads
 * a zone-less time in the host's own, so the same question would answer
 * differently on a laptop in Madrid and on a server in UTC — a difference
 * nobody asked for and nothing would report. `Date` also accepts a good deal
 * that is not ISO at all, engine by engine, so the shape is checked here
 * instead of being left to it.
 */
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Whether an upstream timestamp says which moment it means. `+0200` counts. */
const ZONED = /(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Whether the day a string starts with is one the calendar has.
 *
 * `Date` answers 2 March for 30 February instead of refusing it, so a shape
 * check alone lets an impossible day through as a different, real one. Only the
 * leading calendar day is read, so the offset is none of this check's business
 * and an evening timestamp west of Greenwich is not mistaken for a rollover.
 * Anything that does not start with a day is not this check's to judge.
 */
function dayExists(value: string): boolean {
  const lead = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (lead === null) return true;
  const [, year, month, day] = lead.map(Number) as [number, number, number, number];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCMonth() + 1 === month && calendar.getUTCDate() === day;
}

function parseBound(value: string, name: string, endOfDay: boolean): Date {
  const invalid = (): ConduitError =>
    new ConduitError(
      "invalid_input",
      `"${name}" must be an ISO date (2026-10-01) or a datetime that names its ` +
        `offset (2026-10-01T08:00:00Z, 2026-10-01T10:00:00+02:00). Got "${value}".`,
      { adapterId: ADAPTER_ID },
    );

  if (DATE_ONLY.test(value)) {
    const start = new Date(`${value}T00:00:00.000Z`);
    // `Date` rolls 2026-02-30 over to March instead of refusing it.
    if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== value) throw invalid();
    return endOfDay ? new Date(start.getTime() + DAY_MS - 1) : start;
  }

  if (!DATETIME.test(value)) throw invalid();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw invalid();
  // The shape being right does not make the day real: `2026-02-30T00:00:00Z`
  // matches the pattern and becomes 2 March without a word.
  if (!dayExists(value)) throw invalid();
  return parsed;
}

/**
 * The window to ask for.
 *
 * Refused here rather than sent: a `from` after `to` is an empty answer the
 * service would give without saying why, and "no workouts" would read as "you
 * did not train".
 */
export function resolveWindow(input: Pick<Input, "from" | "to">, now: Date): { from: Date; to: Date } {
  const to = input.to === undefined ? now : parseBound(input.to, "to", true);
  // Counted back from `to`, not from now: an old `to` with no `from` would
  // otherwise land the default start after its own end.
  const from =
    input.from === undefined
      ? new Date(to.getTime() - DEFAULT_WINDOW_DAYS * DAY_MS)
      : parseBound(input.from, "from", false);

  if (from.getTime() > to.getTime()) {
    throw new ConduitError(
      "invalid_input",
      `"from" (${from.toISOString()}) is after "to" (${to.toISOString()}).`,
      { adapterId: ADAPTER_ID },
    );
  }
  return { from, to };
}

/**
 * When a workout says it happened, or nothing readable.
 *
 * `completedAt`'s name is a candidate list and its format is unobserved, so
 * this is the one place that admits it could come back unreadable instead of
 * letting `NaN` flow into a comparison and a filter.
 */
function completedMs(entry: { completedAt: string | null }): number | undefined {
  if (entry.completedAt === null) return undefined;
  // A timestamp that names no zone is read as UTC, not as the host's. `Date`
  // would use wherever the process happens to run, so the same question would
  // put a late-evening workout in a different month on a laptop in Madrid and
  // on a server in UTC — and nothing would say which. Choosing UTC can still
  // be wrong, if the service means a gym-local wall clock, but it is wrong by
  // a fixed and nameable amount instead of by the deployment.
  const raw = entry.completedAt;
  // A bare day becomes midnight UTC rather than `2026-10-31Z`, which V8 happens
  // to accept and the ISO grammar does not — so the same value would be a date
  // on one runtime and `undated` on another.
  const named = ZONED.test(raw) ? raw : DATE_ONLY.test(raw) ? `${raw}T00:00:00Z` : `${raw}Z`;
  const ms = Date.parse(named);
  // An upstream day the calendar lacks is unreadable, not a different day:
  // rolled over to 2 March it would be counted in a month the member may not
  // have trained in, with nothing saying so. `undated` is where that shows.
  if (Number.isNaN(ms) || !dayExists(raw)) return undefined;
  return ms;
}

/**
 * Sorting, counting, filtering and truncating are computed, so they live here
 * and not in `mappers.json`: a mapper says where a value comes from, not what
 * we work out from it. `execute` only calls this.
 *
 * The window is applied here rather than trusted to the query parameters. The
 * service's own filtering has never been watched, and the field it would be
 * filtering on is a guess on our side too — so echoing the window that was
 * asked for while counting whatever came back would turn either mistake into a
 * confident wrong number: a member told they trained five hundred times in
 * October.
 *
 * Entries that cannot be dated are not dropped and not counted as inside. They
 * are reported separately, because "we could not read the dates" and "you did
 * not train" are different answers and only one of them is ever true here.
 */
export function toWorkoutList(
  payload: unknown,
  window: { from: Date; to: Date },
  limit: number,
): WorkoutList {
  const mapped = applyMapper(MAPPERS, "workoutList", payload, ADAPTER_ID);
  const all = (mapped["workouts"] as unknown[]).map((row) => workout.parse(row));

  const from = window.from.getTime();
  const to = window.to.getTime();
  const dated: { entry: (typeof all)[number]; at: number }[] = [];
  let undated = 0;
  for (const entry of all) {
    const at = completedMs(entry);
    if (at === undefined) undated += 1;
    else if (at >= from && at <= to) dated.push({ entry, at });
  }

  dated.sort((a, b) => b.at - a.at);
  const shown = dated.slice(0, limit).map((row) => row.entry);

  return workoutList.parse({
    window: { from: window.from.toISOString(), to: window.to.toISOString() },
    total: dated.length,
    returned: shown.length,
    truncated: dated.length > shown.length,
    undated,
    workouts: shown,
  });
}

export const listWorkouts = defineTool<DuinSession, typeof listWorkoutsInput>({
  name: "list_workouts",
  description:
    `List the signed-in member's own gym workouts in a date range, most recent first (default: the last ${DEFAULT_WINDOW_DAYS} days). ` +
    "Each has an id, when it was completed, a name, how long it took and how many exercises it held. " +
    "`total` is how many fell in the window and `returned` how many you got, so say when it was truncated. " +
    "`undated` counts entries whose date could not be read at all: above zero, say some entries could not be dated instead of counting them, " +
    "and when `total` is zero while `undated` is not, do not answer how often they trained — the dates were unreadable, which is not the same as a month off. " +
    "Use this for how often they trained or what they did on a day; it carries no per-set detail.",
  descriptions: {
    es:
      `Lista los entrenamientos propios del gimnasio de la persona que ha iniciado sesión en un rango de fechas, del más reciente al más antiguo (por defecto, los últimos ${DEFAULT_WINDOW_DAYS} días). ` +
      "Cada uno trae identificador, cuándo se completó, nombre, cuánto duró y cuántos ejercicios tenía. " +
      "`total` es cuántos cayeron en el rango y `returned` cuántos se devolvieron, así que avisa cuando se haya truncado. " +
      "`undated` cuenta las entradas cuya fecha no se pudo leer: si es mayor que cero, di que algunas no se pudieron fechar en vez de contarlas, " +
      "y si `total` es cero mientras `undated` no lo es, no respondas cuántas veces entrenó — las fechas no se pudieron leer, que no es lo mismo que un mes sin ir. " +
      "No incluye el detalle de cada serie.",
  },
  input: listWorkoutsInput,
  readOnly: true,
  // No cache: a member may log a session and ask about it straight away.
  async execute(session, input) {
    const window = resolveWindow(input, new Date());
    const { gymLocationId } = await session.auth.token();
    const payload = await session.egymHttp.requestJson<unknown>("/mwa/api/workouts/v1.0/workouts", {
      query: {
        completedAfter: window.from.toISOString(),
        completedBefore: window.to.toISOString(),
        gymLocationId,
        // Both copied from the capture, which is the only reason they are
        // these values. METRIC is what a Spanish gym reports in, and the
        // locale picks which translation of an activity's name comes back —
        // the mapper prefers `es` for the same reason. Changing either is safe
        // for this tool's shape; it changes what the member reads, so it would
        // want asking rather than assuming.
        measurementSystem: "METRIC",
        locale: "es-ES",
      },
    });
    return toWorkoutList(payload, window, input.limit);
  },
});
