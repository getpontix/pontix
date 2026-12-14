import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_RESULT_BYTES, capResult } from "./result-cap.js";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const text = (t: string): CallToolResult["content"][number] => ({ type: "text", text: t });
const image = (data: string): CallToolResult["content"][number] => ({ type: "image", data, mimeType: "image/png" });

describe("capResult", () => {
  it("defaults to 256 KiB", () => {
    expect(DEFAULT_MAX_RESULT_BYTES).toBe(262_144);
  });

  it("returns a result under the cap untouched", () => {
    const result = { content: [text("small")] };
    expect(capResult(result, 1000)).toBe(result);
  });

  it("cuts text to the cap, says how much was dropped, and sets the flag", () => {
    const result = { content: [text("a".repeat(5000))] };
    const capped = capResult(result, 1000);
    expect(bytes(capped)).toBeLessThanOrEqual(1000);
    expect(capped._meta).toMatchObject({ truncated: true });
    expect(capped.content).toHaveLength(2);
    const [kept, note] = capped.content as { type: "text"; text: string }[];
    expect(kept!.text.length).toBeGreaterThan(500);
    expect(kept!.text.length).toBeLessThan(5000);
    expect(note!.text).toMatch(/truncated.*of \d+ bytes were dropped.*1000-byte limit/);
  });

  it("cuts on a character boundary, never inside a surrogate pair", () => {
    const result = { content: [text("😀".repeat(2000))] };
    const capped = capResult(result, 1001);
    const kept = (capped.content[0] as { text: string }).text;
    expect(kept).toMatch(/^(?:😀)*$/u);
    expect(kept.length % 2).toBe(0);
  });

  it("keeps an image that fits and drops, with a note, one that does not; never half an image", () => {
    const small = image("S".repeat(100));
    const big = image("B".repeat(5000));
    const capped = capResult({ content: [text("hello"), small, big, text("z".repeat(3000))] }, 1500);
    const parts = capped.content as { type: string; data?: string; text?: string }[];
    expect(parts.filter((p) => p.type === "image")).toEqual([small]);
    expect(parts.some((p) => p.data?.startsWith("B"))).toBe(false);
    expect(parts.at(-1)?.text).toMatch(/truncated/);
    expect(capped._meta).toMatchObject({ truncated: true });
    expect(bytes(capped)).toBeLessThanOrEqual(1500);
  });

  it("drops structuredContent, which a cut would leave invalid, and keeps other _meta", () => {
    const capped = capResult({ content: [text("x".repeat(4000))], structuredContent: { a: 1 }, _meta: { trace: "t" } }, 800);
    expect(capped).not.toHaveProperty("structuredContent");
    expect(capped._meta).toEqual({ trace: "t", truncated: true });
  });

  it("stays within the cap when the upstream sends a large _meta or unknown keys", () => {
    const result = {
      content: [text("a".repeat(5000))],
      _meta: { trace: "m".repeat(4000) },
      extra: "x".repeat(4000),
    } as CallToolResult;
    const capped = capResult(result, 2000);
    expect(bytes(capped)).toBeLessThanOrEqual(2000);
    expect(capped._meta).toEqual({ truncated: true });
    expect("extra" in capped).toBe(false);
  });

  it("still says it truncated when the cap is smaller than the note's own room", () => {
    const capped = capResult({ content: [text("x".repeat(500))] }, 50);
    expect(capped._meta).toMatchObject({ truncated: true });
    expect((capped.content.at(-1) as { text: string }).text).toMatch(/truncated/);
  });
});
