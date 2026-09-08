import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyMapper, type MapperSet } from "@conduit/core";
import { z } from "zod";

export const ADAPTER_ID = "playtomic";

/**
 * Where each field is read from.
 *
 * Loaded from `mappers.json` rather than written here: field names are the part
 * that breaks, and a correction to a name should not need a release. Read from
 * disk rather than imported, because an import is resolved once and could never
 * be reloaded.
 */
const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Playtomic's, and deliberately **not** data: they are what
 * the tools promise, so a mapper may change where a value is read from but
 * never what a caller receives. Every mapped result is validated against them.
 */
export const player = z.object({
  id: z.string(),
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  gender: z.string().nullable(),
});

export const match = z.object({
  id: z.string(),
  /** Exactly as reported upstream — no timezone guessing on our side. */
  startsAt: z.string().nullable(),
  sport: z.string().nullable(),
  venue: z.string().nullable(),
  /** Court or resource name when the upstream names one. */
  court: z.string().nullable(),
  playerCount: z.number().nullable(),
});

/**
 * Who is in a match.
 *
 * A name and a level, and nothing else. The route publishes each player's
 * email, phone number, DUPR id and photographs too; none of that is needed to
 * know who you are playing with, and every extra field is a third party's
 * detail handed somewhere it did not need to go.
 */
export const matchPlayer = z.object({
  name: z.string(),
  level: z.number().nullable(),
  position: z.string().nullable(),
});

export const matchRoster = z.object({
  matchId: z.string(),
  players: z.array(matchPlayer),
});

export const matchPage = z.object({
  matches: z.array(match),
  page: z.number().int(),
  hasMore: z.boolean(),
});

export type Player = z.infer<typeof player>;
export type MatchPlayer = z.infer<typeof matchPlayer>;
export type MatchRoster = z.infer<typeof matchRoster>;
export type Match = z.infer<typeof match>;
export type MatchPage = z.infer<typeof matchPage>;

export const getPlayerInput = z.object({});

export const listUpcomingMatchesInput = z.object({
  page: z.number().int().min(0).default(0).describe("Page of results, soonest first. Starts at 0."),
  size: z.number().int().min(1).max(50).default(20).describe("Matches per page, at most 50."),
  fromDate: z
    .string()
    .optional()
    .describe("Only matches starting at or after this date, as YYYY-MM-DDTHH:mm:ss. Defaults to now."),
});

export function toPlayer(payload: unknown): Player {
  return player.parse(applyMapper(MAPPERS, "player", payload, ADAPTER_ID));
}

/**
 * How many players are in a match.
 *
 * Computed, not looked up: this route publishes `teams`, each with its own
 * `players`, and the number anybody wants is the sum across them. A mapper says
 * where a value comes from; a sum over a nested array is something we work out,
 * so it stays here in code where it can be read.
 */
function playersIn(row: unknown): number | null {
  if (typeof row !== "object" || row === null) return null;
  const teams = (row as { teams?: unknown }).teams;
  if (!Array.isArray(teams)) return null;

  return teams.reduce<number>((total, team) => {
    const players = (team as { players?: unknown } | null)?.players;
    return total + (Array.isArray(players) ? players.length : 0);
  }, 0);
}

/** The rows as the engine found them, so a computed field can line up with them. */
function rawRows(payload: unknown): readonly unknown[] {
  if (Array.isArray(payload)) return payload;
  if (typeof payload !== "object" || payload === null) return [];
  const record = payload as Record<string, unknown>;
  // The same candidate list the definition uses, read from it rather than
  // repeated — one envelope rename must not need fixing in two places.
  for (const key of MAPPERS["matchPage"]?.kind === "page" ? MAPPERS["matchPage"].rows.from : []) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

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

export function toMatchPage(payload: unknown, page: number, size: number): MatchPage {
  const mapped = applyMapper(MAPPERS, "matchPage", payload, ADAPTER_ID, { page });

  // `hasMore` is worked out, not looked up, and that is where the line falls.
  // No pagination envelope was ever captured for this route, so a full page is
  // the only signal another may exist. A mapper says where a value comes from;
  // what we calculate stays here, in code, where it can be reasoned about.
  const rows = mapped["matches"] as Record<string, unknown>[];
  // Zipped by index: the engine maps rows with `Array.prototype.map`, which
  // preserves order, so the nth mapped match is the nth raw one.
  const raw = rawRows(payload);
  const matches = rows.map((match, index) => ({ ...match, playerCount: playersIn(raw[index]) }));

  return matchPage.parse({ ...mapped, matches, hasMore: rows.length >= size });
}
