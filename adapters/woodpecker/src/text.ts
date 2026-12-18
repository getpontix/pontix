/**
 * Plain-text hygiene for everything Woodpecker sends that a person or a build
 * wrote: commit messages, branch names, step errors and, above all, log lines.
 *
 * All of it is untrusted. A log is whatever a build printed, and a build can
 * print anything, so the text is cleaned of what a terminal would act on and cut
 * to a length, and the tools return it as data in fields named for what it is.
 */

// Written with `\u` escapes in a `RegExp` rather than as literals so the control
// characters they match are visible in the source instead of invisible in it.
const OSC = new RegExp("\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)?", "g");
const CSI = new RegExp("\\u001b\\[[0-?]*[ -/]*[@-~]", "g");
/**
 * Every other escape: `ESC c`, `ESC 7`, `ESC =`, and those with intermediate bytes such as `ESC ( B` (select a character set).
 * It runs after the CSI and OSC patterns, which own `ESC [` and `ESC ]`.
 */
const SHORT_ESCAPE = new RegExp("\\u001b[ -/]*[0-~]", "g");
/**
 * What is left of the C0 and C1 controls once tab is kept, plus the line and
 * paragraph separators, the bidirectional overrides and isolates (which can
 * reorder text so it reads as something else), the zero-width characters and the
 * byte order mark.
 */
const UNSAFE = new RegExp(
  "[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\u200b-\\u200f\\ufeff]",
  "g",
);

/** The text without ANSI escape sequences or control characters; tab and newline survive. */
export function stripTerminal(text: string): string {
  return text.replace(OSC, "").replace(CSI, "").replace(SHORT_ESCAPE, "").replace(UNSAFE, "");
}

/** `text` cut to `max` characters, with an ellipsis when something was cut. */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, Math.max(0, max - 1)).join("")}…`;
}

/**
 * One line of free text for a field: the first non-empty line, cleaned and cut.
 * A commit message's subject is what identifies it; its body is the part that
 * runs to pages.
 */
export function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  for (const line of value.split(/\r\n|\r|\n/)) {
    const cleaned = stripTerminal(line).trim();
    if (cleaned !== "") return clip(cleaned, max);
  }
  return null;
}

/** Free text that may run to several lines (a step's error), cleaned and cut. */
export function block(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .split(/\r\n|\r|\n/)
    .map((line) => stripTerminal(line).trimEnd())
    .join("\n")
    .trim();
  return cleaned === "" ? null : clip(cleaned, max);
}

/** A Unix-seconds timestamp as an ISO instant; null for the zero Woodpecker uses for "not yet". */
export function instant(seconds: unknown): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Whole seconds between two Unix-seconds timestamps, when both exist and the order makes sense. */
export function secondsBetween(started: unknown, finished: unknown): number | null {
  if (typeof started !== "number" || typeof finished !== "number") return null;
  if (!(started > 0) || !(finished >= started)) return null;
  return Math.round(finished - started);
}
