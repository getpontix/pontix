import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_TAIL_BYTES, HISTORY_LIMIT, auditPathFor, mergeHistory, readAuditTail } from "./history.js";
import type { CallEvent } from "./status.js";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "pontix-history-"));
}

function line(at: number, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    ts: new Date(at).toISOString(),
    source: "connector",
    module: "mercadona",
    tool: "mercadona_list_orders",
    outcome: "ok",
    durationMs: 5,
    ...over,
  });
}

function call(at: number, over: Partial<CallEvent> = {}): CallEvent {
  return { at, module: "mercadona", tool: "mercadona_list_orders", outcome: "ok", durationMs: 5, ...over };
}

describe("reading the audit tail", () => {
  it("finds the audit beside the status file", () => {
    expect(auditPathFor("/x/state/status.json")).toBe("/x/state/audit.jsonl");
  });

  it("returns newest first, with the error code", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(path, [line(1000), line(2000, { outcome: "error", errorCode: "upstream_changed" })].join("\n") + "\n");

    const events = readAuditTail(path);

    expect(events.map((e) => e.at)).toEqual([2000, 1000]);
    expect(events[0]).toMatchObject({ outcome: "error", code: "upstream_changed", source: "connector" });
  });

  it("means no calls when there is no audit", () => {
    expect(readAuditTail(join(dir(), "audit.jsonl"))).toEqual([]);
  });

  it("means no calls when the audit cannot be read as a file", () => {
    expect(readAuditTail(dir())).toEqual([]);
  });

  it("skips malformed lines and lines of the wrong shape", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(
      path,
      [
        line(1000),
        "not json",
        "[]",
        "null",
        line(2000, { outcome: "weird" }),
        line(2000, { durationMs: "5" }),
        line(2000, { module: "" }),
        JSON.stringify({ ts: "nope", module: "a", tool: "b", outcome: "ok", durationMs: 1 }),
        line(3000),
      ].join("\n") + "\n",
    );

    expect(readAuditTail(path).map((e) => e.at)).toEqual([3000, 1000]);
  });

  it("copies named fields only", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(path, line(1000, { arguments: { secret: "x" }, message: "leak", source: "mcp-server" }) + "\n");

    const [event] = readAuditTail(path);

    expect(Object.keys(event ?? {}).sort()).toEqual(["at", "durationMs", "module", "outcome", "source", "tool"]);
    expect(event?.source).toBe("mcp-server");
  });

  it("reads the access path and the token id when a line has them, and reads a line without them as before", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(
      path,
      [line(1000), line(2000, { via: "rest", tokenId: "tok_1" }), line(3000, { via: "carrier-pigeon", tokenId: "x".repeat(500) })].join("\n") + "\n",
    );

    const [third, second, first] = readAuditTail(path);

    expect(first).not.toHaveProperty("via");
    expect(first).not.toHaveProperty("tokenId");
    expect(second).toMatchObject({ via: "rest", tokenId: "tok_1" });
    // An access path the panel does not know, and an id that is not a short text, are not carried.
    expect(third).not.toHaveProperty("via");
    expect(third).not.toHaveProperty("tokenId");
  });

  it("reads only a bounded tail and drops the line the bound cut", () => {
    const path = join(dir(), "audit.jsonl");
    const old = Array.from({ length: 5000 }, (_, i) => line(1000 + i, { tool: `old_${i}` }));
    writeFileSync(path, old.join("\n") + "\n");

    const events = readAuditTail(path, 100_000);

    // The file is far larger than the bound, so the oldest calls are not read,
    // and the one the bound cut in half is not parsed as a call.
    expect(Buffer.byteLength(old.join("\n"))).toBeGreaterThan(AUDIT_TAIL_BYTES);
    expect(events.at(-1)?.tool).not.toBe("old_0");
    expect(events[0]?.tool).toBe("old_4999");
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.tool).toMatch(/^old_\d+$/);
  });

  it("goes on into the rotated file only when the tail is short", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(`${path}.1`, [line(1), line(2)].join("\n") + "\n");
    writeFileSync(path, [line(3)].join("\n") + "\n");

    expect(readAuditTail(path).map((e) => e.at)).toEqual([3, 2, 1]);

    const full = join(dir(), "audit.jsonl");
    writeFileSync(`${full}.1`, line(1) + "\n");
    writeFileSync(full, [line(2), line(3)].join("\n") + "\n");
    // With two lines wanted and two present, the rotated file is not consulted.
    expect(readAuditTail(full, 2).map((e) => e.at)).toEqual([3, 2]);
  });

  it("caps the list at the limit", () => {
    const path = join(dir(), "audit.jsonl");
    writeFileSync(path, Array.from({ length: 300 }, (_, i) => line(1000 + i)).join("\n") + "\n");

    const events = readAuditTail(path);

    expect(events).toHaveLength(HISTORY_LIMIT);
    expect(events[0]?.at).toBe(1299);
  });
});

describe("merging this run with the audit", () => {
  it("keeps history when this run has no events", () => {
    expect(mergeHistory([], [call(2), call(1)]).map((e) => e.at)).toEqual([2, 1]);
  });

  it("lists a call once, and keeps the detail from this run", () => {
    const current = [call(2, { outcome: "error", code: "x", detail: "boom" })];
    const audit = [call(2, { outcome: "error", code: "x" }), call(1)];

    const merged = mergeHistory(current, audit);

    expect(merged).toHaveLength(2);
    expect(merged[0]?.detail).toBe("boom");
  });

  it("keeps two genuinely identical calls", () => {
    const merged = mergeHistory([call(5), call(5)], [call(5), call(5)]);
    expect(merged).toHaveLength(2);

    // One in this run and two persisted: the second persisted one is its own call.
    expect(mergeHistory([call(5)], [call(5), call(5)])).toHaveLength(2);
    // Two in this run and one persisted: nothing is lost either.
    expect(mergeHistory([call(5), call(5)], [call(5)])).toHaveLength(2);
  });

  it("does not merge calls that differ in any compared field", () => {
    const base = call(5);
    for (const other of [call(6), call(5, { tool: "t" }), call(5, { module: "m" }), call(5, { outcome: "cached" }), call(5, { durationMs: 6 })]) {
      expect(mergeHistory([base], [other]), JSON.stringify(other)).toHaveLength(2);
    }
  });

  it("caps at 200, newest first", () => {
    const audit = Array.from({ length: 250 }, (_, i) => call(1000 - i));
    const merged = mergeHistory([call(5000)], audit);

    expect(merged).toHaveLength(HISTORY_LIMIT);
    expect(merged[0]?.at).toBe(5000);
    expect(merged[1]?.at).toBe(1000);
  });
});
