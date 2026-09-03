import { ConduitError } from "@conduit/core";
import { z } from "zod";

export const ADAPTER_ID = "playtomic";

/**
 * Normalised shapes returned to the model.
 *
 * These are ours, not Playtomic's. Upstream fields are mapped into them so an
 * upstream rename breaks one mapper instead of every consumer, and the model
 * sees a handful of relevant fields instead of a whole match document.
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

/**
 * Field resolution for an undocumented upstream.
 *
 * The captured collection recorded requests but not responses — its own README
 * says the matches route "needs validation against a real account response" —
 * so every name below is **unverified**. Committing to one name would fail on a
 * rename that could have been survived, so each field lists the candidates
 * worth trying, and a miss reports the keys the upstream actually sent. One
 * real call collapses each list to the name that hit.
 */
function pick(payload: unknown, candidates: readonly string[]): unknown {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of candidates) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function text(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number") return String(value);
  return null;
}

function numeric(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function count(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (Array.isArray(value)) return value.length;
  return null;
}

/**
 * Reports a shape mismatch with the keys the upstream sent — and only the keys.
 *
 * A match document carries player names and a venue address. None of that
 * belongs in an error a model will read, so values never appear here.
 */
export function upstreamChanged(what: string, payload: unknown): ConduitError {
  const keys =
    typeof payload === "object" && payload !== null
      ? Object.keys(payload as Record<string, unknown>).join(", ")
      : typeof payload;
  return new ConduitError(
    "upstream_changed",
    `${what} did not match the expected shape. Keys received: ${keys || "(none)"}`,
    { adapterId: ADAPTER_ID },
  );
}

export function toPlayer(payload: unknown): Player {
  const id = text(pick(payload, ["id", "user_id", "userId"]));
  if (id === null) throw upstreamChanged("The player response", payload);

  return player.parse({
    id,
    displayName: text(pick(payload, ["full_name", "fullName", "name", "display_name", "nickname"])),
    email: text(pick(payload, ["email", "email_address"])),
    level: numeric(pick(payload, ["level_value", "levelValue", "level", "rating"])),
    gender: text(pick(payload, ["gender", "sex"])),
  });
}

/** A venue arrives either as a nested object or as a flat name. */
function venueName(payload: unknown): string | null {
  const tenant = pick(payload, ["tenant", "venue", "club"]);
  return (
    text(pick(tenant, ["tenant_name", "tenantName", "name"])) ??
    text(pick(payload, ["tenant_name", "tenantName", "venue_name", "venueName"]))
  );
}

function toMatch(payload: unknown): Match {
  const id = text(pick(payload, ["match_id", "matchId", "id"]));
  if (id === null) throw upstreamChanged("A match in the response", payload);

  return {
    id,
    startsAt: text(pick(payload, ["start_date", "startDate", "starts_at", "startsAt", "start"])),
    sport: text(pick(payload, ["sport_id", "sportId", "sport"])),
    venue: venueName(payload),
    court: text(pick(pick(payload, ["resource", "court"]), ["name", "resource_name"])),
    playerCount: count(pick(payload, ["players", "registrations", "player_count", "playerCount"])),
  };
}

export function toMatchPage(payload: unknown, page: number, size: number): MatchPage {
  // A bare array is handled too, in case this route is not paginated at all.
  const rows = Array.isArray(payload)
    ? payload
    : pick(payload, ["matches", "content", "results", "items", "data"]);
  if (!Array.isArray(rows)) throw upstreamChanged("The match list response", payload);

  return matchPage.parse({
    matches: rows.map(toMatch),
    page,
    // No pagination envelope was captured, so a full page is the only signal
    // that another may exist. Never claim there are more than there are.
    hasMore: rows.length >= size,
  });
}
