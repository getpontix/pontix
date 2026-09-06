import { existsSync, readFileSync, statSync } from "node:fs";

/** One tool call, as `conduit serve` recorded it. */
export interface CallEvent {
  readonly at: number;
  readonly module: string;
  readonly tool: string;
  readonly outcome: "ok" | "error" | "cached";
  readonly durationMs: number;
  readonly code?: string;
  readonly detail?: string;
}

export interface Activity {
  /** False when no server has run yet, so the panel can say so instead of showing zero. */
  readonly reported: boolean;
  readonly startedAt?: number;
  readonly updatedAt?: number;
  readonly events: readonly CallEvent[];
  /** How stale the report is. A stdio server only writes while it is running. */
  readonly ageMs?: number;
}

/**
 * Reads what the last server run published.
 *
 * `conduit serve` is a child process an MCP client owns, so the panel cannot
 * ask it anything — it reads what the run left behind. That is a feature for the
 * case that matters: the file survives the process, and a call that failed
 * because an upstream changed shape is exactly what you want to read afterwards.
 */
export function readActivity(path: string): Activity {
  if (!existsSync(path)) return { reported: false, events: [] };

  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      startedAt?: number;
      updatedAt?: number;
      events?: unknown;
    };
    const events = Array.isArray(parsed.events) ? (parsed.events as CallEvent[]) : [];
    return {
      reported: true,
      ...(typeof parsed.startedAt === "number" ? { startedAt: parsed.startedAt } : {}),
      ...(typeof parsed.updatedAt === "number" ? { updatedAt: parsed.updatedAt } : {}),
      events,
      ageMs: Date.now() - statSync(path).mtimeMs,
    };
  } catch {
    // A half-written or hand-edited file must not take the panel down.
    return { reported: false, events: [] };
  }
}

/**
 * The events worth a person's attention.
 *
 * `upstream_changed` means a mapper stopped matching the service — the failure
 * this whole project is built to make visible — so it is separated from
 * ordinary errors rather than buried in a list with them.
 */
export function drift(events: readonly CallEvent[]): readonly CallEvent[] {
  return events.filter((event) => event.code === "upstream_changed");
}
