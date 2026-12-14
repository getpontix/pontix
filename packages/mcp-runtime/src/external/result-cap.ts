import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Decision 5: 256 KiB of serialized result unless the server's limits say otherwise. */
export const DEFAULT_MAX_RESULT_BYTES = 256 * 1024;

/** Room kept for the closing note and the `_meta` flag. */
const NOTE_RESERVE = 320;

const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

type Part = CallToolResult["content"][number];

/**
 * Cuts a result down to `maxBytes` of serialized JSON, and says so.
 *
 * Nothing is dropped silently. Text is kept up to the cap, cut on a character
 * boundary (never inside a surrogate pair). A part that is not text (an image,
 * audio, an embedded resource) is kept whole when it still fits and dropped
 * whole when it does not: cutting base64 in the middle would hand a client
 * something that looks like an image and is not. A final text part states how
 * much was dropped, and `_meta.truncated` is set. `structuredContent` is dropped
 * with it, because a cut structure would no longer match its output schema.
 */
export function capResult(result: CallToolResult, maxBytes: number): CallToolResult {
  const total = size(result);
  if (total <= maxBytes) return result;

  let remaining = Math.max(0, maxBytes - NOTE_RESERVE - size({ content: [] }));
  const kept: Part[] = [];
  for (const part of result.content) {
    const whole = size(part);
    if (whole <= remaining) {
      kept.push(part);
      remaining -= whole + 1; // the comma between parts
      continue;
    }
    if (part.type === "text" && typeof part.text === "string") {
      const cut = fitText(part, remaining);
      if (cut !== undefined) {
        kept.push(cut);
        remaining = 0;
      }
    }
  }

  const base: CallToolResult = {
    ...result,
    content: kept,
    _meta: { ...result._meta, truncated: true },
  };
  delete base.structuredContent;
  // The note is sized after the fact, so the figure it states is the real one.
  const withoutNote = size(base);
  const dropped = Math.max(0, total - withoutNote);
  base.content = [
    ...kept,
    {
      type: "text",
      text: `[Pontix truncated this result: about ${dropped} of ${total} bytes were dropped to stay within the ${maxBytes}-byte limit for this server.]`,
    },
  ];
  return base;
}

/** The longest prefix of the part's text whose serialized part fits `budget`, or undefined if none does. */
function fitText(part: Part & { type: "text"; text: string }, budget: number): Part | undefined {
  const fits = (length: number): boolean => size({ ...part, text: part.text.slice(0, length) }) <= budget;
  if (!fits(0)) return undefined;
  let low = 0;
  let high = part.text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  // Never end on the first half of a surrogate pair.
  const last = part.text.charCodeAt(low - 1);
  if (low > 0 && last >= 0xd800 && last <= 0xdbff) low--;
  return { ...part, text: part.text.slice(0, low) };
}
