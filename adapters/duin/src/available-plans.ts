import type { DuinSession } from "./session.js";

/**
 * The raw available-plans response, shared by `list_plans` and `get_plan`.
 *
 * Not cached: the member may create or change a plan and ask about it straight
 * away. The query is copied from the capture: METRIC is what a Spanish gym
 * reports in, and the locale picks which translation of a name comes back.
 */
export async function fetchAvailablePlans(session: DuinSession): Promise<unknown> {
  const { gymLocationId } = await session.auth.token();
  return session.egymHttp.requestJson<unknown>("/mwa/api/workouts/v1.1/available-plans", {
    query: { gymLocationId, measurementSystem: "METRIC", locale: "es-ES" },
  });
}
