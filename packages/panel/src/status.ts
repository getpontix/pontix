import { existsSync, readFileSync, statSync } from "node:fs";

/** One tool call, as `pontix serve` recorded it. */
export interface CallEvent {
  readonly at: number;
  /** The connector's id, or for a proxied tool the external MCP server's id. */
  readonly module: string;
  readonly tool: string;
  /** What `module` names. Absent means a connector, as in a report written before MCP servers existed. */
  readonly source?: "mcp-server" | "connector";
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
  /**
   * Whether the server that wrote this is still up.
   *
   * The age of the file cannot answer it: `pontix serve` writes when it starts
   * and when a tool is called, and nothing in between — so a server that came
   * up an hour ago and served nothing looks exactly like one that died an hour
   * ago. The process id it recorded answers it outright.
   */
  readonly running?: boolean;
  /** Absent when the report predates the panel knowing to look for one. */
  readonly pid?: number;
  /**
   * Whether the server runs with `--allow-third-party-data`. Absent from a
   * server that does not report it, which is not the same as off: show nothing.
   */
  readonly allowThirdPartyData?: boolean;
}

/**
 * Reads what the last server run published.
 *
 * `pontix serve` is a child process an MCP client owns, so the panel cannot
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
      pid?: number;
      allowThirdPartyData?: unknown;
      events?: unknown;
    };
    const events = Array.isArray(parsed.events) ? (parsed.events as CallEvent[]) : [];
    return {
      reported: true,
      ...(typeof parsed.startedAt === "number" ? { startedAt: parsed.startedAt } : {}),
      ...(typeof parsed.updatedAt === "number" ? { updatedAt: parsed.updatedAt } : {}),
      ...(typeof parsed.pid === "number" ? { pid: parsed.pid, running: alive(parsed.pid) } : {}),
      ...(typeof parsed.allowThirdPartyData === "boolean" ? { allowThirdPartyData: parsed.allowThirdPartyData } : {}),
      events,
      ageMs: Date.now() - statSync(path).mtimeMs,
    };
  } catch {
    // A half-written or hand-edited file must not take the panel down.
    return { reported: false, events: [] };
  }
}

/**
 * Whether a process with that id exists.
 *
 * Signal 0 checks for the process without touching it: `ESRCH` means there is
 * none, and `EPERM` means there is one this user may not signal — which is
 * still an answer of yes.
 *
 * Not exact, and the inexactness is worth naming: an id is reused eventually,
 * so a long-dead server whose number came round again reads as running. The
 * cost of that is a green lamp on a local page, which is why this is a `kill`
 * probe rather than a heartbeat the server would have to keep writing.
 */
function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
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

/**
 * Whether a connector's most recent call failed because its site wanted the
 * owner's human check, and nothing has settled it since.
 *
 * The latest call decides: a later success (or any other outcome) clears it,
 * because then the check is evidently not in the way any more. `passedAt` is
 * when the owner last passed the check from the panel; a call that began before
 * that saw the old state, so it no longer counts.
 */
export function humanCheckNeeded(events: readonly CallEvent[], moduleId: string, passedAt?: number): boolean {
  let latest: CallEvent | undefined;
  for (const event of events) {
    if (event.module === moduleId && (latest === undefined || event.at > latest.at)) latest = event;
  }
  if (latest?.code !== "human_check_required") return false;
  return passedAt === undefined || latest.at > passedAt;
}
