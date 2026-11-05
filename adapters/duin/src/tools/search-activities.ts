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
 * Paging arithmetic is computed, so it lives here and not in `mappers.json`,
 * as in `toPlanList`.
 *
 * **One unreadable row fails the whole call, on purpose**: the decision, and
 * what it would take to re-open it, is written up on `toPlanList`.
 *
 * `hasMore` has two ways to be true. The service's own `nextPageToken` is the
 * direct answer, but if that key is ever renamed it would read as absent and
 * `hasMore` would silently go false, stopping pagination dead. The count gives
 * it a second way to be right: when the total is known and the pages so far do
 * not reach it, there is more.
 */
export function toActivityList(payload: unknown, requested: Pick<Input, "page" | "limit">): ActivityList {
  const mapped = applyMapper(MAPPERS, "activityList", payload, ADAPTER_ID);
  const rows = (mapped["activities"] as unknown[]).map((row) => activity.parse(row));

  // The service's own page, so a mismatch is visible. The requested page is
  // only a fallback for a response that carries none.
  const page = (mapped["page"] as number | null) ?? requested.page;
  // Not `rows.length`: a missing total must stay missing, not become a
  // confident wrong one.
  const total = mapped["total"] as number | null;
  const token = mapped["nextPageToken"] as string | null;

  const hasMore = token !== null || (total !== null && (page + 1) * requested.limit < total);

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
    "and `hasMore` whether to ask for the next `page`. It carries no description, images, videos, muscles or equipment: use it to find an activity, not to describe one.",
  descriptions: {
    es:
      "Busca en el catálogo de ejercicios de eGym, una página por llamada: sirve para encontrar una actividad y su identificador por nombre o tipo. " +
      "Cada resultado trae identificador, nombre, categoría, dificultad y valor met. " +
      "IMPORTANTE: es todo el catálogo de eGym, no el inventario del gimnasio. Incluye máquinas inteligentes que este gimnasio no tiene, " +
      "así que nunca le digas al socio que su gimnasio tiene una actividad solo porque aparece aquí. " +
      "El filtro `category` (STRENGTH, COORDINATION, MOBILITY, FITNESS_CLASS) no es el campo `category` de cada resultado " +
      "(FREE_WEIGHTS, EGYM_MACHINE, TREADMILL, ...): son dos vocabularios distintos, así que una búsqueda STRENGTH que devuelve filas FREE_WEIGHTS indica que el filtro funcionó; no vuelvas a filtrar por tu cuenta. " +
      "`total` es cuántas coinciden en todas las páginas (nulo cuando el servicio no lo indicó), `returned` cuántas trae esta página " +
      "y `hasMore` si conviene pedir la siguiente `page`. No incluye descripción, imágenes, vídeos, músculos ni equipamiento: sirve para encontrar una actividad, no para describirla.",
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
        name: input.name,
        category: input.category,
        page: input.page,
        pageSize: input.limit,
      },
    });
    return toActivityList(payload, input);
  },
});
