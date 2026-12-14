import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AuditLog } from "./audit.js";
import type { ExternalServerStatus } from "./external/hub.js";
import type { ModuleStatus } from "./options.js";

/**
 * What one tool call did.
 *
 * `detail` carries the *mapped* error message, which for an undocumented
 * upstream is the useful part: the mappers report the keys a service actually
 * sent, never their values, so this is safe to persist and is exactly what you
 * need to see when a response shape drifts.
 */
export interface CallEvent {
  readonly at: number;
  /** The connector's id, or for a proxied tool the external server's id. */
  readonly module: string;
  readonly tool: string;
  /**
   * What kind of module `module` names. Absent means a connector, so a report
   * written before external servers existed reads as it always did.
   */
  readonly source?: "mcp-server" | "connector";
  /**
   * Which account the call was for. Absent means the module's primary account,
   * so a single-account setup writes exactly what it always did.
   */
  readonly account?: string;
  readonly outcome: "ok" | "error" | "cached";
  readonly durationMs: number;
  readonly code?: string;
  readonly detail?: string;
}

export interface StatusReport {
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly pid: number;
  readonly modules: readonly ModuleStatus[];
  /**
   * The external MCP servers, as they are now. Absent when none is configured, and
   * in a report from a server that predates them. Carries state, reasons and tool
   * names only: never an env value, a header or a secret.
   */
  readonly mcpServers?: readonly ExternalServerStatus[];
  /**
   * Whether the server runs with `allowThirdPartyData`, which serves every tool
   * that returns other people's data whatever the operator agreed to per tool.
   * Written by every server that knows the flag; absent in a report from an
   * older one, which a reader must take as "not known", not as "off".
   */
  readonly allowThirdPartyData?: boolean;
  /** Most recent first. Bounded, because this file is written on every call. */
  readonly events: readonly CallEvent[];
}

/** Enough to see a pattern; small enough to rewrite on every call without thinking. */
const MAX_EVENTS = 250;

/**
 * Publishes what the server is doing, for anything that is not the server.
 *
 * A file rather than a socket, deliberately: `pontix serve` is a child process
 * an MCP client spawns and kills, so it has no port and no lifetime of its own.
 * A file is readable after the process is gone, which is when you most want to
 * know why a tool call failed.
 *
 * The shape here is the shape an HTTP endpoint would serve later, so moving to
 * one is a transport change rather than a redesign.
 */
export class StatusReporter {
  readonly #path: string;
  readonly #startedAt = Date.now();
  readonly #allowThirdPartyData: boolean | undefined;
  #modules: readonly ModuleStatus[] = [];
  readonly #audit: AuditLog | undefined;
  #mcpServers: readonly ExternalServerStatus[] = [];
  #events: CallEvent[] = [];

  constructor(path: string, options: { readonly allowThirdPartyData?: boolean | undefined; readonly audit?: AuditLog | undefined } = {}) {
    this.#path = path;
    this.#audit = options.audit;
    this.#allowThirdPartyData = options.allowThirdPartyData;
  }

  modules(modules: readonly ModuleStatus[]): void {
    this.#modules = modules;
    this.#flush();
  }

  /** Written only when something changed: this is called after every tool list change. */
  mcpServers(servers: readonly ExternalServerStatus[]): void {
    if (JSON.stringify(servers) === JSON.stringify(this.#mcpServers)) return;
    this.#mcpServers = servers;
    this.#flush();
  }

  record(event: CallEvent): void {
    // The one place both connector and MCP server calls pass: the persistent
    // audit is fed here, so the two can never disagree about what was recorded.
    this.#audit?.append(event);
    this.#events.unshift(event);
    if (this.#events.length > MAX_EVENTS) this.#events.length = MAX_EVENTS;
    this.#flush();
  }

  /**
   * Never throws and never blocks the caller's outcome.
   *
   * Reporting is a convenience; a full disk or a read-only mount must not turn
   * a working tool call into a failed one.
   */
  #flush(): void {
    const report: StatusReport = {
      startedAt: this.#startedAt,
      updatedAt: Date.now(),
      pid: process.pid,
      modules: this.#modules,
      ...(this.#mcpServers.length === 0 ? {} : { mcpServers: this.#mcpServers }),
      ...(this.#allowThirdPartyData === undefined ? {} : { allowThirdPartyData: this.#allowThirdPartyData }),
      events: this.#events,
    };

    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      // Written aside and renamed, so a reader never sees half a file.
      const staging = join(dirname(this.#path), `.${process.pid}.status.tmp`);
      writeFileSync(staging, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
      renameSync(staging, this.#path);
    } catch {
      /* Reporting is not the job. */
    }
  }
}
