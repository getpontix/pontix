import { applyMapper } from "@conduit/core";
import { z } from "zod";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";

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
export function rawRows(payload: unknown): readonly unknown[] {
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

/**
 * A page of matches.
 *
 * Here rather than in a tool file because two tools return it — your own
 * matches and a club's open ones — and it is the one thing they promise
 * identically. A transform only one tool uses lives with that tool.
 */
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
