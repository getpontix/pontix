import { existsSync, readFileSync, statSync } from "node:fs";

/** One tool call, as `pontix serve` recorded it. */
export interface CallEvent {
  readonly at: number;
  /** The connector's id, or for a proxied tool the external MCP server's id. */
  readonly module: string;
  readonly tool: string;
  /** What `module` names. Absent means a connector, as in a report written before MCP servers existed. */
  readonly source?: "mcp-server" | "connector";
  /** Which access path asked. Absent means MCP, as in every record written before there were others. */
  readonly via?: "rest" | "cli";
  /** The API token's id, never its secret. */
  readonly tokenId?: string;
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
  /**
   * What the server's `--allow-writes` opens, as it was typed: `true` for every
   * write tool, the entries (`wallapop:work`), or `false`. Absent from a server
   * that does not report it, which is not the same as none.
   */
  readonly allowWrites?: boolean | readonly string[];
  /**
   * Per module, what the server binds `--allow-writes` and `default` to, as it
   * reported it. Absent from a server that does not report it.
   */
  readonly writeBindings?: Readonly<Record<string, { readonly primary: string; readonly legacyDefault: boolean }>>;
  /**
   * When an authenticated MCP client last completed the handshake with the
   * server, and what it called itself. Absent from a server that does not
   * report it, which is not the same as "nobody connected": say nothing then.
   */
  readonly clients?: ClientSignal;
}

/** What the status file says about MCP clients. Metadata only: no token, address or argument. */
export interface ClientSignal {
  /** How many handshakes this server run has seen. */
  readonly count: number;
  readonly lastAt?: number;
  /** The client's own claim about its name: untrusted, already cleaned and shortened. */
  readonly lastName?: string;
}

const MAX_CLIENT_NAME = 64;

/**
 * The client's self-declared name, made safe to keep and to show.
 *
 * It is whatever the client chose to send, so it is cleaned again here even
 * though the server cleaned it: the file is not trusted either. Control and
 * format characters go (they can hide text or break a line), whitespace
 * collapses, and the length is capped by characters, not bytes. Markup is not
 * stripped, because the page escapes everything it draws.
 */
export function cleanClientName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  const shortened = [...cleaned].slice(0, MAX_CLIENT_NAME).join("").trim();
  return shortened === "" ? undefined : shortened;
}

function readClients(raw: unknown): ClientSignal | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { count, lastAt, lastName } = raw as { count?: unknown; lastAt?: unknown; lastName?: unknown };
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return undefined;
  const name = cleanClientName(lastName);
  return {
    count,
    ...(typeof lastAt === "number" && Number.isFinite(lastAt) ? { lastAt } : {}),
    ...(name === undefined ? {} : { lastName: name }),
  };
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
      allowWrites?: unknown;
      modules?: unknown;
      clients?: unknown;
      events?: unknown;
    };
    const clients = readClients(parsed.clients);
    const writeBindings = readWriteBindings(parsed.modules);
    const events = Array.isArray(parsed.events) ? (parsed.events as CallEvent[]) : [];
    return {
      reported: true,
      ...(typeof parsed.startedAt === "number" ? { startedAt: parsed.startedAt } : {}),
      ...(typeof parsed.updatedAt === "number" ? { updatedAt: parsed.updatedAt } : {}),
      ...(typeof parsed.pid === "number" ? { pid: parsed.pid, running: alive(parsed.pid) } : {}),
      ...(typeof parsed.allowThirdPartyData === "boolean" ? { allowThirdPartyData: parsed.allowThirdPartyData } : {}),
      ...(typeof parsed.allowWrites === "boolean" ? { allowWrites: parsed.allowWrites } : {}),
      ...(Array.isArray(parsed.allowWrites) && parsed.allowWrites.every((entry) => typeof entry === "string")
        ? { allowWrites: parsed.allowWrites as string[] }
        : {}),
      ...(writeBindings === undefined ? {} : { writeBindings }),
      ...(clients === undefined ? {} : { clients }),
      events,
      ageMs: Date.now() - statSync(path).mtimeMs,
    };
  } catch {
    // A half-written or hand-edited file must not take the panel down.
    return { reported: false, events: [] };
  }
}

/** Another process's output: a module counts only with both fields well formed. */
function readWriteBindings(modules: unknown): Record<string, { primary: string; legacyDefault: boolean }> | undefined {
  if (!Array.isArray(modules)) return undefined;
  const found: Record<string, { primary: string; legacyDefault: boolean }> = {};
  for (const module of modules as { id?: unknown; writeBinding?: { primary?: unknown; legacyDefault?: unknown } }[]) {
    const binding = module?.writeBinding;
    if (typeof module?.id === "string" && typeof binding?.primary === "string" && typeof binding.legacyDefault === "boolean") {
      found[module.id] = { primary: binding.primary, legacyDefault: binding.legacyDefault };
    }
  }
  return Object.keys(found).length === 0 ? undefined : found;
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
