import { applyMapper, defineTool, naiveUtcNow } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "../mappers.js";
import { matchPlayer, matchRoster, rawRows, type MatchRoster } from "../shapes.js";
import type { PlaytomicSession } from "../session.js";

export const listMatchPlayersInput = z.object({
  venueId: z
    .string()
    .optional()
    .describe(
      "A club's Playtomic id, to see who is signed up to matches there. Omit for your own upcoming matches.",
    ),
  matchId: z.string().optional().describe("Only this match, out of whichever set was asked for."),
});

/**
 * The *other* people in each upcoming match.
 *
 * The operator is dropped, and that is not tidiness. Everything behind the
 * third-party gate should be somebody else's data and nothing more: leaving the
 * account holder in would put their own name behind an opt-in that exists to
 * protect other people, and would make the tool's own description false. Their
 * own details are `get_player`'s job.
 *
 * Read from the same response `toMatchPage` reads, because this route is the
 * only one carrying players and there is no per-match endpoint. Walked in code
 * rather than by a mapper: `teams[].players[]` is a nested collection, and
 * flattening one is something we work out.
 */
export function toMatchRosters(
  payload: unknown,
  operatorId: string,
  matchId?: string,
): MatchRoster[] {
  const rosters: MatchRoster[] = [];

  for (const row of rawRows(payload)) {
    if (typeof row !== "object" || row === null) continue;
    const record = row as Record<string, unknown>;
    const id = typeof record["match_id"] === "string" ? record["match_id"] : undefined;
    if (id === undefined) continue;
    if (matchId !== undefined && id !== matchId) continue;

    const teams = Array.isArray(record["teams"]) ? record["teams"] : [];
    const players = teams
      .flatMap((team) => {
        const list = (team as { players?: unknown } | null)?.players;
        return Array.isArray(list) ? list : [];
      })
      // Matched on the id the login returned, not on a name: two people can
      // share a name and nobody should be dropped from a roster by coincidence.
      .filter((one) => (one as { user_id?: unknown } | null)?.user_id !== operatorId);

    rosters.push(
      matchRoster.parse({
        matchId: id,
        players: players.map((one) => matchPlayer.parse(applyMapper(MAPPERS, "matchPlayer", one, ADAPTER_ID))),
      }),
    );
  }

  return rosters;
}

export const listMatchPlayers = defineTool<PlaytomicSession, typeof listMatchPlayersInput>({
  name: "list_match_players",
  description:
    "See who is signed up to matches: your own upcoming ones, or a club's if you name it. Returns each player's name and level. Returns other people's data — the account holder is never included, and no one's contact details ever are.",
  descriptions: {
    es: "Muestra quién está apuntado a los partidos: los tuyos, o los de un club si lo indicas. Devuelve el nombre y el nivel de cada jugador. Devuelve datos de otras personas — el titular de la cuenta nunca aparece, y los datos de contacto de nadie tampoco.",
  },
  input: listMatchPlayersInput,
  readOnly: true,
  thirdPartyData: ["names", "levels", "preferred positions"],
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { userId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        // One scope or the other; the route answers 400 with neither.
        ...(input.venueId === undefined ? { user_id: userId } : { tenant_id: input.venueId }),
        sport_id: "PADEL",
        from_start_date: naiveUtcNow(),
        sort: "start_date,ASC",
        size: 50,
        page: 0,
      },
    });
    return { matches: toMatchRosters(payload, userId, input.matchId) };
  },
});
