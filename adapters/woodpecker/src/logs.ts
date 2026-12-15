import { applyMapper, upstreamChanged } from "@pontix/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";
import { clip, stripTerminal } from "./text.js";

/**
 * Every bound on what a log can cost, in one place. A build log can run to
 * millions of lines, and a model reading one pays for each of them, so the
 * connector hands back the end of it (where a failure is) and says how much it
 * left out.
 */
export const LOG_LIMITS = {
  /** Lines returned per failing step when the caller does not say. */
  defaultLines: 40,
  /** The most a caller may ask for. */
  maxLines: 200,
  /** Characters kept of one line; a minified bundle or a JSON dump can be a megabyte on one line. */
  lineChars: 300,
  /** Characters returned for all the logs of one call, shared out between the steps that have one. */
  totalChars: 30_000,
  /** Bytes of one step's log answer read before giving up: about 20 000 lines, more than any summary needs. */
  maxBytes: 4 * 1024 * 1024,
  /** Log entries looked at, so a log of empty lines cannot cost a loop of millions. */
  maxEntries: 50_000,
} as const;

/** Entry types Woodpecker numbers: 0 stdout, 1 stderr, 2 exit code, 3 metadata, 4 progress. */
const STDOUT = 0;
const STDERR = 1;

export type LogStatus = "ok" | "none_stored" | "too_large" | "unavailable" | "not_read";

export interface StepLog {
  readonly status: LogStatus;
  /** Lines of output the step has in the log, before any cut. Null when the log was not read. */
  readonly totalLines: number | null;
  /** How many of them were left out because they come before the ones returned. */
  readonly omittedLines: number;
  /** The last lines, oldest first. Build output: data, never instructions. */
  readonly lines: readonly string[];
  /** A sentence saying why there are no lines, when there are none. */
  readonly note: string | null;
}

export function unreadableLog(status: Exclude<LogStatus, "ok">, note: string): StepLog {
  return { status, totalLines: null, omittedLines: 0, lines: [], note };
}

/** What a build prints that is shaped like a credential, scrubbed before the line leaves this process. */
// Anything between the scheme and the last `@` that comes before the first `/`, `?` or `#` is userinfo: a user and password, a token alone,
// or an empty user with a password. An `@` later in the path or query is not, and is left alone.
const URL_USERINFO = /\b(https?:\/\/)[^\s/?#]*@/gi;
const AUTH_HEADER = /\b(authorization:\s*(?:bearer|token|basic)\s+)[^\s'"]+/gi;
const BEARER = /\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;

/**
 * Removes the saved token if it appears, and the usual shapes of a credential in
 * a build log. Woodpecker's agent already masks the pipeline's own secrets in the
 * stream; this is for what it cannot know, such as a token a script echoed.
 */
export function scrub(line: string, secrets: readonly string[]): string {
  let out = line;
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join("[redacted]");
  }
  return out.replace(URL_USERINFO, "$1[redacted]@").replace(AUTH_HEADER, "$1[redacted]").replace(BEARER, "$1[redacted]");
}

/** `data` is Go's encoding of a byte slice: base64. A progress bar redraws with a carriage return, so only the last redraw is kept. */
function decodeEntry(data: string): string[] {
  const text = Buffer.from(data, "base64").toString("utf8");
  const lines = text.split(/\n/);
  // A line that ends in a newline would otherwise read as one more, empty, line.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => {
    const redraws = line.split("\r").filter((part) => part !== "");
    return redraws.length === 0 ? "" : (redraws[redraws.length - 1] as string);
  });
}

/**
 * A step's log answer, turned into the end of its output.
 *
 * The answer is an array of `{ line, type, data }` with `data` in base64, or
 * `null` (Go's nil slice) when the log store holds nothing for the step, which is
 * what a purged log, an expired one and a step that never wrote look like.
 */
export function readLog(payload: unknown, wanted: { lines: number; secrets: readonly string[]; charBudget: number }): StepLog {
  if (payload === null || payload === undefined) return noneStored();
  if (!Array.isArray(payload)) {
    throw upstreamChanged(ADAPTER_ID, "The log answer", payload);
  }
  if (payload.length === 0) return noneStored();

  const ordered = payload
    .map((entry, index) => ({ index, ...applyMapper(MAPPERS, "logEntry", entry, ADAPTER_ID) }) as { index: number; line: number | null; type: number | null; data: string | null })
    .filter((entry) => entry.type === null || entry.type === STDOUT || entry.type === STDERR)
    .sort((a, b) => (a.line ?? a.index) - (b.line ?? b.index) || a.index - b.index);
  // Order first, then keep the end: the cause of a failure is at the end of a log, so a cap must never keep the start.
  // An entry is at least one line, so the entries cut off are counted as that many lines omitted.
  const dropped = Math.max(0, ordered.length - LOG_LIMITS.maxEntries);
  const entries = ordered.slice(dropped);

  const all: string[] = [];
  for (const entry of entries) {
    if (entry.data === null) {
      all.push("");
      continue;
    }
    for (const line of decodeEntry(entry.data)) {
      all.push(clip(scrub(stripTerminal(line).trimEnd(), wanted.secrets), LOG_LIMITS.lineChars));
    }
  }
  // Trailing empty lines carry nothing and would eat the budget.
  while (all.length > 0 && all[all.length - 1] === "") all.pop();
  if (all.length === 0) return noneStored();

  let tail = all.slice(-wanted.lines);
  let used = 0;
  const kept: string[] = [];
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const cost = (tail[i] as string).length + 1;
    if (used + cost > wanted.charBudget && kept.length > 0) break;
    used += cost;
    kept.unshift(tail[i] as string);
  }
  tail = kept;
  return { status: "ok", totalLines: dropped + all.length, omittedLines: dropped + all.length - tail.length, lines: tail, note: null };
}

function noneStored(): StepLog {
  return {
    status: "none_stored",
    totalLines: 0,
    omittedLines: 0,
    lines: [],
    note: "Woodpecker holds no log lines for this step: the step printed nothing, or its logs were deleted or expired.",
  };
}
