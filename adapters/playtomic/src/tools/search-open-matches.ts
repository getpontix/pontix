import { defineTool, naiveUtcNow } from "@conduit/core";
import { z } from "zod";
import { toMatchPage } from "../shapes.js";
import type { PlaytomicSession } from "../session.js";

export const searchOpenMatchesInput = z.object({
  venueId: z
    .string()
    .min(1)
    .describe(
      "The club to search, as its Playtomic tenant id. Required: this route refuses an unscoped search, and a global one would be meaningless anyway. Your own matches report it.",
    ),
  page: z.number().int().min(0).default(0).describe("Page of results, soonest first. Starts at 0."),
  size: z.number().int().min(1).max(50).default(20).describe("Matches per page, at most 50."),
  fromDate: z
    .string()
    .optional()
    .describe("Only matches starting at or after this UTC time, as YYYY-MM-DDTHH:mm:ss. Defaults to now."),
  toDate: z
    .string()
    .optional()
    .describe("Only matches starting at or before this UTC time, as YYYY-MM-DDTHH:mm:ss."),
});

/**
 * Matches at a club, with room to join.
 *
 * Carries no names: the same match shape as your own matches, so what a caller
 * learns is when, where and how many places are taken. That is why this tool
 * needs no opt-in.
 *
 * A club is required, and that is the service's rule rather than ours: this
 * route answers 400 without either a `user_id` or a `tenant_id`, and a search
 * across every public match on the platform would be meaningless. Measured
 * 2026-09-08, along with `visibility`, which the captured collection sends and
 * the service now rejects outright.
 */
export const searchOpenMatches = defineTool<PlaytomicSession, typeof searchOpenMatchesInput>({
  name: "search_open_matches",
  description:
    "Find padel matches at a club, soonest first. Needs the club's Playtomic id. Returns start time, venue, court and how many players are already in — never who they are.",
  descriptions: {
    es: "Busca partidos de pádel en un club, del más cercano al más lejano. Necesita el identificador del club en Playtomic. Devuelve hora de inicio, club, pista y cuántos jugadores hay ya apuntados — nunca quiénes son.",
  },
  input: searchOpenMatchesInput,
  readOnly: true,
  cacheTtlMs: 60_000,
  async execute(session, input) {
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        tenant_id: input.venueId,
        sport_id: "PADEL",
        from_start_date: input.fromDate ?? naiveUtcNow(),
        ...(input.toDate === undefined ? {} : { to_start_date: input.toDate }),
        sort: "start_date,ASC",
        size: input.size,
        page: input.page,
      },
    });
    return toMatchPage(payload, input.page, input.size);
  },
});
