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
  /** Playtomic's own level number, whatever scale it publishes. */
  level: z.number().nullable(),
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

export const matchPage = z.object({
  matches: z.array(match),
  page: z.number().int(),
  hasMore: z.boolean(),
});

export type Player = z.infer<typeof player>;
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

export function toMatchPage(payload: unknown, page: number, size: number): MatchPage {
  const mapped = applyMapper(MAPPERS, "matchPage", payload, ADAPTER_ID, { page });

  // `hasMore` is worked out, not looked up, and that is where the line falls.
  // No pagination envelope was ever captured for this route, so a full page is
  // the only signal another may exist. A mapper says where a value comes from;
  // what we calculate stays here, in code, where it can be reasoned about.
  const rows = mapped["matches"] as readonly unknown[];
  return matchPage.parse({ ...mapped, hasMore: rows.length >= size });
}
