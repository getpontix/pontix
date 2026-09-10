import { defineTool, naiveUtcNow } from "@conduit/core";
import { z } from "zod";
import { toMatchPage } from "../shapes.js";
import type { PlaytomicSession } from "../session.js";

export const listUpcomingMatchesInput = z.object({
  page: z.number().int().min(0).default(0).describe("Page of results, soonest first. Starts at 0."),
  size: z.number().int().min(1).max(50).default(20).describe("Matches per page, at most 50."),
  fromDate: z
    .string()
    .optional()
    .describe("Only matches starting at or after this date, as YYYY-MM-DDTHH:mm:ss. Defaults to now."),
});

export const listUpcomingMatches = defineTool<PlaytomicSession, typeof listUpcomingMatchesInput>({
  name: "list_upcoming_matches",
  description:
    "List the signed-in player's upcoming padel matches, soonest first, one page at a time. Returns match id, start time, sport, venue, court and how many players are in.",
  descriptions: {
    es: "Lista tus próximos partidos de pádel, del más cercano al más lejano, por páginas. Devuelve identificador, hora de inicio, deporte, club, pista y cuántos jugadores hay apuntados.",
  },
  input: listUpcomingMatchesInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { userId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        user_id: userId,
        sport_id: "PADEL",
        // UTC, measured rather than assumed: a match booked for 18:30 arrives as
        // `16:30:00`, so asking "from now" with a local clock excluded a match
        // ninety minutes away and made the account look empty.
        from_start_date: input.fromDate ?? naiveUtcNow(),
        sort: "start_date,ASC",
        size: input.size,
        page: input.page,
      },
    });
    return toMatchPage(payload, input.page, input.size);
  },
});
