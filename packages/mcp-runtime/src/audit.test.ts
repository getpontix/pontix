import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuditLog, auditLine } from "./audit.js";
import type { CallEvent } from "./report.js";

const dirs: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "pontix-audit-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const event = (extra: Partial<CallEvent> = {}): CallEvent => ({
  at: Date.UTC(2026, 11, 15, 10, 0, 0),
  module: "fuel",
  tool: "fuel_search",
  outcome: "ok",
  durationMs: 12,
  ...extra,
});
const lines = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("audit lines", () => {
  it("describe a connector call, with source connector by default", () => {
    expect(auditLine(event())).toEqual({
      ts: "2026-12-15T10:00:00.000Z",
      source: "connector",
      module: "fuel",
      tool: "fuel_search",
      outcome: "ok",
      durationMs: 12,
    });
  });

  it("describe an MCP server call with its error code, and nothing else", () => {
    const full: CallEvent = {
      ...event({ module: "dokploy", tool: "dokploy_deploy", source: "mcp-server", outcome: "error", code: "outcome_unknown" }),
      detail: "SECRET-IN-MESSAGE",
      account: "work",
    };
    const line = auditLine(full);
    expect(line).toEqual({
      ts: "2026-12-15T10:00:00.000Z",
      source: "mcp-server",
      module: "dokploy",
      tool: "dokploy_deploy",
      outcome: "error",
      durationMs: 12,
      errorCode: "outcome_unknown",
    });
  });
});

describe("audit lines of a call that did not come through MCP", () => {
  it("name the access path and the token's id, and nothing else about the caller", () => {
    const line = auditLine({ ...event({ via: "rest", tokenId: "tok_1" }), detail: "SECRET-IN-MESSAGE" } as CallEvent);

    expect(line).toMatchObject({ via: "rest", tokenId: "tok_1" });
    expect(JSON.stringify(line)).not.toContain("SECRET-IN-MESSAGE");
  });

  it("carry neither for an MCP call, which is what every line was before", () => {
    expect(auditLine(event())).not.toHaveProperty("via");
    expect(auditLine(event())).not.toHaveProperty("tokenId");
  });
});

describe("the audit file", () => {
  it("is appended to, one JSON line per call, in a private file", async () => {
    const path = join(tmp(), "state", "audit.jsonl");
    const audit = new AuditLog(path, { logger: { warn: vi.fn() } });
    audit.append(event());
    audit.append(event({ tool: "fuel_other" }));
    await audit.drain();
    expect(lines(path).map((l) => l["tool"])).toEqual(["fuel_search", "fuel_other"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("rotates at the threshold, keeping three older files and dropping the oldest", async () => {
    const path = join(tmp(), "audit.jsonl");
    const one = `${JSON.stringify(auditLine(event()))}\n`.length;
    const audit = new AuditLog(path, { logger: { warn: vi.fn() }, maxBytes: one * 2 });
    for (let i = 0; i < 10; i++) audit.append(event({ tool: `t${i}` }));
    await audit.drain();

    expect(existsSync(`${path}.1`) && existsSync(`${path}.2`) && existsSync(`${path}.3`)).toBe(true);
    expect(existsSync(`${path}.4`)).toBe(false);
    // Newest in the live file, older ones behind it, and nothing split across files.
    const all = [path, `${path}.1`, `${path}.2`, `${path}.3`].flatMap((file) => lines(file).map((l) => l["tool"]));
    expect(lines(path).at(-1)?.["tool"]).toBe("t9");
    expect(new Set(all).size).toBe(all.length);
    for (const file of [path, `${path}.1`, `${path}.2`, `${path}.3`]) {
      expect(statSync(file).size).toBeLessThanOrEqual(one * 2);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it("says once when it cannot write, drops the lines, and never throws", async () => {
    const dir = tmp();
    const path = join(dir, "audit.jsonl");
    mkdirSync(path); // a directory where the file should be: every append fails
    const warn = vi.fn();
    const audit = new AuditLog(path, { logger: { warn } });
    expect(() => {
      audit.append(event());
      audit.append(event());
    }).not.toThrow();
    await audit.drain();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
