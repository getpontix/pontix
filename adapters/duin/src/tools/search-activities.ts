import { applyMapper, defineTool } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { activity, activityList, type ActivityList } from "../shapes.js";
import type { DuinSession } from "../session.js";

const DEFAULT_LIMIT = 20;
/** The page size the capture used; nothing recorded says the service takes more. */
const MAX_LIMIT = 50;
const MAX_NAME_LENGTH = 100;
const ONE_HOUR_MS = 3_600_000;

/**
 * What the search filters by. Not the `category` on a row, which is a different
 * vocabulary (see `activity.category` in `shapes.ts`).
 *
 * An enum is safe here in a way it would not be on a row: a value the service
 * does not know costs the caller one retry, where on a row it would fail a
 * whole list.
 */
const SEARCH_CATEGORIES = ["STRENGTH", "COORDINATION", "MOBILITY", "FITNESS_CLASS"] as const;

export const searchActivitiesInput = z.object({
  name: z
    .string()
    .trim()
    .max(MAX_NAME_LENGTH)
    .optional()
    .describe("Part of an activity's name to search for, sent to the service as typed. Omit it to list everything in the category."),
  category: z
    .enum(SEARCH_CATEGORIES)
    .optional()
    .describe(
      "Only activities of this kind: STRENGTH, COORDINATION, MOBILITY or FITNESS_CLASS. Omit it for all. " +
        "This is not the `category` field on each result, which is a different vocabulary (FREE_WEIGHTS, EGYM_MACHINE, TREADMILL, ...): a STRENGTH search returning FREE_WEIGHTS rows is the filter working.",
    ),
  page: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("Which page to return, counting from 0. The result says whether there is another one (`hasMore`)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`How many activities per page. At most ${MAX_LIMIT}. The result also says how many matched in all.`),
});

type Input = z.infer<typeof searchActivitiesInput>;

/**
 * Reading the envelope and the rows together is computed, so it lives here
 * and not in `mappers.json`, as in `toPlanList`.
 *
 * **One unreadable row fails the whole call, on purpose**: the decision, and
 * what it would take to re-open it, is written up on `toPlanList`.
 *
 * `hasMore` is the service's own `nextPageToken` and nothing else.
 *
 * Deriving it from `count` as well was tried and taken back out. One page is
 * all that is ever in hand: nothing in a response says how many rows the pages
 * behind it held, and `MAX_LIMIT` is the size one capture used rather than a
 * published contract. Every arithmetic that fills that gap guesses. Measuring
 * earlier pages at the size requested ends pagination early whenever the
 * service hands back a short page, losing rows; measuring them at the size of
 * the page in hand calls the ordinary last partial page unfinished, costing a
 * request on every search whose total is not a multiple of the limit, and
 * leans on the service answering an out-of-range page with no rows — which
 * nothing here has observed it do.
 *
 * So this reports what the service said and does not invent the rest, which is
 * what the rest of this connector does with a value it was not given. The cost
 * is named: if that key is renamed, `hasMore` goes false and paging stops
 * early. That is drift for the operator to catch — `conduit capture duin`
 * reports which candidate key each field hit — and deliberately not something
 * the model is asked to infer, because the comparison that would reveal it,
 * `total` against the rows in hand, is equally true on the ordinary last page
 * of a large result, where nothing is wrong at all.
 */
export function toActivityList(payload: unknown, requested: Pick<Input, "page">): ActivityList {
  const mapped = applyMapper(MAPPERS, "activityList", payload, ADAPTER_ID);
  const rows = (mapped["activities"] as unknown[]).map((row) => activity.parse(row));

  // The service's own page, so a mismatch is visible. The requested page is
  // only a fallback for a response that carries none.
  const page = (mapped["page"] as number | null) ?? requested.page;
  // Not `rows.length`: a missing total must stay missing, not become a
  // confident wrong one.
  const total = mapped["total"] as number | null;
  const token = mapped["nextPageToken"] as string | null;

  const hasMore = token !== null;

  return activityList.parse({ page, total, returned: rows.length, hasMore, activities: rows });
}

export const searchActivities = defineTool<DuinSession, typeof searchActivitiesInput>({
  name: "search_activities",
  description:
    "Search eGym's exercise catalogue, one page per call: find an activity and its id by name or kind. " +
    "Each result has an id, a name, a category, a difficulty and a met value. " +
    "IMPORTANT: this is the whole eGym catalogue, not the gym's inventory. It includes smart machines this gym does not own, " +
    "so never tell the member their gym has an activity because it is listed here. " +
    "The `category` filter (STRENGTH, COORDINATION, MOBILITY, FITNESS_CLASS) is not the `category` field on each result " +
    "(FREE_WEIGHTS, EGYM_MACHINE, TREADMILL, ...): they are two different vocabularies, so a STRENGTH search returning FREE_WEIGHTS rows means the filter worked; do not filter again yourself. " +
    "`total` is how many matched across all pages (null when the service did not say), `returned` how many this page holds, " +
    "and `hasMore` whether the service offered a next page: follow it to page through, and when it is false there are no more pages on offer. " +
    "It carries no description, images, videos, muscles or equipment: use it to find an activity, not to describe one.",
  descriptions: {
    es:
      "Busca en el catálogo de ejercicios de eGym, una página por llamada: sirve para encontrar una actividad y su identificador por nombre o tipo. " +
      "Cada resultado trae identificador, nombre, categoría, dificultad y valor met. " +
      "IMPORTANTE: es todo el catálogo de eGym, no el inventario del gimnasio. Incluye máquinas inteligentes que este gimnasio no tiene, " +
      "así que nunca le digas al socio que su gimnasio tiene una actividad solo porque aparece aquí. " +
      "El filtro `category` (STRENGTH, COORDINATION, MOBILITY, FITNESS_CLASS) no es el campo `category` de cada resultado " +
      "(FREE_WEIGHTS, EGYM_MACHINE, TREADMILL, ...): son dos vocabularios distintos, así que una búsqueda STRENGTH que devuelve filas FREE_WEIGHTS indica que el filtro funcionó; no vuelvas a filtrar por tu cuenta. " +
      "`total` es cuántas coinciden en todas las páginas (nulo cuando el servicio no lo indicó), `returned` cuántas trae esta página " +
      "y `hasMore` si el servicio ofreció una página siguiente: seguilo para ir paginando, y cuando sea falso no hay más páginas ofrecidas. " +
      "No incluye descripción, imágenes, vídeos, músculos ni equipamiento: sirve para encontrar una actividad, no para describirla.",
  },
  input: searchActivitiesInput,
  readOnly: true,
  // An hour, unlike plans and workouts: this is eGym's static exercise library,
  // not the member's data, so nothing they do makes it stale. The runtime keys
  // the cache by the input, so each page and filter is cached on its own.
  cacheTtlMs: ONE_HOUR_MS,
  async execute(session, input) {
    const { gymLocationId } = await session.auth.token();
    const payload = await session.egymHttp.requestJson<unknown>("/mwa/api/workouts/v2.0/activities", {
      query: {
        gymLocationId,
        locale: "es-ES",
        // A name of nothing but whitespace trims to "", and "" would go out as
        // a real query parameter: `HttpClient` only leaves out `undefined`. An
        // empty `name` filter is a request nobody has observed this service
        // answer, and it has exactly one possible meaning anyway — no name
        // filter — so it is read as the omission it is rather than refused.
        // Nothing is being guessed on the member's behalf: there is no second
        // reading of searching for the empty string.
        name: input.name === "" ? undefined : input.name,
        category: input.category,
        page: input.page,
        pageSize: input.limit,
      },
    });
    return toActivityList(payload, input);
  },
});
