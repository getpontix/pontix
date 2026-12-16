import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CallEvent } from "./status.js";

/** How many calls the Activity view lists. */
export const HISTORY_LIMIT = 200;
/** The most of an audit file read for one request. A tail is plenty for 200 lines of metadata. */
export const AUDIT_TAIL_BYTES = 256 * 1024;

/** The audit sits beside the status file; `pontix serve` writes it (see mcp-runtime's audit.ts). */
export function auditPathFor(statusFile: string): string {
  return join(dirname(statusFile), "audit.jsonl");
}

const OUTCOMES: ReadonlySet<string> = new Set(["ok", "error", "cached"]);
const MAX_TEXT = 200;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" && value.length <= MAX_TEXT ? value : undefined;
}

/**
 * One audit line as a call, or undefined when it is not one. Named fields are
 * copied and checked one by one: the file is a place anything could have been
 * appended to, and whatever else is on a line is not carried.
 */
function parseLine(line: string): CallEvent | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const at = typeof record.ts === "string" ? Date.parse(record.ts) : Number.NaN;
  const module = text(record.module);
  const tool = text(record.tool);
  const outcome = record.outcome;
  const durationMs = record.durationMs;
  if (!Number.isFinite(at) || module === undefined || tool === undefined) return undefined;
  if (typeof outcome !== "string" || !OUTCOMES.has(outcome)) return undefined;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return undefined;
  const code = text(record.errorCode);
  const tokenId = text(record.tokenId);
  return {
    at,
    module,
    tool,
    source: record.source === "mcp-server" ? "mcp-server" : "connector",
    ...(record.via === "rest" || record.via === "cli" ? { via: record.via } : {}),
    ...(tokenId === undefined ? {} : { tokenId }),
    outcome: outcome as CallEvent["outcome"],
    durationMs,
    ...(code === undefined ? {} : { code }),
  };
}

/** The last `maxBytes` of a file as whole lines, oldest first. A first line cut by the bound is dropped. */
function tailLines(path: string, maxBytes: number): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    let filled = 0;
    // A file rotated or truncated mid-read yields fewer bytes, never an error to surface.
    while (filled < buffer.length) {
      const read = readSync(fd, buffer, filled, buffer.length - filled, start + filled);
      if (read === 0) break;
      filled += read;
    }
    const lines = buffer.subarray(0, filled).toString("utf8").split("\n");
    if (start > 0) lines.shift();
    return lines.filter((line) => line.trim() !== "");
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Nothing to do about a descriptor that will not close.
      }
    }
  }
}

/**
 * The most recent calls the audit holds, newest first. Reads the tail of
 * `audit.jsonl`, and goes on into `audit.jsonl.1` only when that left fewer
 * than `limit` lines. Never throws: no audit, or an unreadable one, is no calls.
 */
export function readAuditTail(path: string, limit: number = HISTORY_LIMIT): CallEvent[] {
  try {
    let lines = tailLines(path, AUDIT_TAIL_BYTES);
    if (lines.length < limit) lines = [...tailLines(`${path}.1`, AUDIT_TAIL_BYTES), ...lines];
    const events: CallEvent[] = [];
    for (let index = lines.length - 1; index >= 0 && events.length < limit; index--) {
      const event = parseLine(lines[index] ?? "");
      if (event !== undefined) events.push(event);
    }
    return events;
  } catch {
    return [];
  }
}

function key(event: Pick<CallEvent, "at" | "module" | "tool" | "outcome" | "durationMs">): string {
  return JSON.stringify([event.at, event.module, event.tool, event.outcome, event.durationMs]);
}

/**
 * This run's events (which carry `detail`) and the persisted calls, as one
 * list, newest first and at most `limit` long.
 *
 * The same call is in both while the server runs. Matching is by count, not
 * by set: two genuinely identical calls leave two lines in each, and each
 * current event uses up exactly one of them.
 */
export function mergeHistory(
  current: readonly CallEvent[],
  audit: readonly CallEvent[],
  limit: number = HISTORY_LIMIT,
): CallEvent[] {
  const unmatched = new Map<string, number>();
  for (const event of current) unmatched.set(key(event), (unmatched.get(key(event)) ?? 0) + 1);
  const persisted = audit.filter((event) => {
    const id = key(event);
    const left = unmatched.get(id) ?? 0;
    if (left === 0) return true;
    unmatched.set(id, left - 1);
    return false;
  });
  // Array#sort is stable, so equal timestamps keep this run's events first.
  return [...current, ...persisted].sort((a, b) => b.at - a.at).slice(0, limit);
}
