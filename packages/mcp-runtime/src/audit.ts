import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { Logger } from "@pontix/core";

/**
 * A persistent, append-only record of every tool call, for connectors and MCP
 * servers alike (issue #176, Decision 6).
 *
 * Metadata only, by construction: a line is built from named fields of the
 * `CallEvent`, never from the event as a whole, so nothing added to an event
 * later (an argument, a result, a message) can reach the file. The mapped error
 * message (`detail`) is left out too: it can quote what an upstream said.
 *
 * Writes go through a queue and never block or fail a call: a write that fails
 * is said once and the line is dropped.
 */

export const AUDIT_MAX_BYTES = 10 * 1024 * 1024;
export const AUDIT_KEEP = 3;

/** The fields of a `CallEvent` the audit reads. Declared here so this module needs nothing from the reporter that feeds it. */
export interface AuditInput {
  readonly at: number;
  readonly module: string;
  readonly tool: string;
  readonly source?: "connector" | "mcp-server" | undefined;
  readonly via?: "rest" | "cli" | undefined;
  readonly tokenId?: string | undefined;
  readonly outcome: "ok" | "error" | "cached";
  readonly durationMs: number;
  readonly code?: string | undefined;
}

export interface AuditLine {
  readonly ts: string;
  readonly source: "connector" | "mcp-server";
  readonly module: string;
  readonly tool: string;
  /** Absent means MCP. */
  readonly via?: "rest" | "cli";
  readonly tokenId?: string;
  readonly outcome: AuditInput["outcome"];
  readonly durationMs: number;
  readonly errorCode?: string;
}

export function auditLine(event: AuditInput): AuditLine {
  return {
    ts: new Date(event.at).toISOString(),
    source: event.source ?? "connector",
    module: event.module,
    tool: event.tool,
    ...(event.via === undefined ? {} : { via: event.via }),
    ...(event.tokenId === undefined ? {} : { tokenId: event.tokenId }),
    outcome: event.outcome,
    durationMs: event.durationMs,
    ...(event.code === undefined ? {} : { errorCode: event.code }),
  };
}

export class AuditLog {
  private queue: Promise<void> = Promise.resolve();
  private size: number | undefined;
  private failed = false;
  private readonly maxBytes: number;

  constructor(
    private readonly path: string,
    private readonly options: { readonly logger: Pick<Logger, "warn">; readonly maxBytes?: number; readonly keep?: number },
  ) {
    this.maxBytes = options.maxBytes ?? AUDIT_MAX_BYTES;
  }

  append(event: AuditInput): void {
    const line = `${JSON.stringify(auditLine(event))}\n`;
    this.queue = this.queue.then(() => this.write(line)).catch((error: unknown) => this.fail(error));
  }

  /** Resolves when every line appended so far has been written or dropped. */
  drain(): Promise<void> {
    return this.queue;
  }

  private async write(line: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    this.size ??= await stat(this.path).then((info) => info.size, () => 0);
    const bytes = Buffer.byteLength(line);
    if (this.size > 0 && this.size + bytes > this.maxBytes) {
      await this.rotate();
      this.size = 0;
    }
    await appendFile(this.path, line, { mode: 0o600 });
    this.size += bytes;
  }

  /** `audit.jsonl` becomes `.1`, `.1` becomes `.2` and so on; the oldest is overwritten. */
  private async rotate(): Promise<void> {
    const keep = this.options.keep ?? AUDIT_KEEP;
    for (let index = keep; index >= 1; index--) {
      const from = index === 1 ? this.path : `${this.path}.${index - 1}`;
      await rename(from, `${this.path}.${index}`).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }

  private fail(error: unknown): void {
    // Forgotten, so the next write looks at the file again instead of trusting a stale size.
    this.size = undefined;
    if (this.failed) return;
    this.failed = true;
    this.options.logger.warn("could not write the audit log; lines are dropped until it can", {
      path: this.path,
      problem: error instanceof Error ? error.message : String(error),
    });
  }
}
