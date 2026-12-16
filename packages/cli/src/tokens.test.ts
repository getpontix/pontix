import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiTokenStore } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTokens } from "./tokens.js";

let dir: string;
let store: ApiTokenStore;
let out: string;
let err: string;
const NOW = Date.parse("2026-12-16T10:00:00Z");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-cli-tokens-"));
  store = new ApiTokenStore(join(dir, "api-tokens.json"), { now: () => NOW });
  out = "";
  err = "";
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const run = (named: string[], flags: string[] = []): void =>
  runTokens(named, flags, {
    store,
    now: () => NOW,
    out: (text) => void (out += text),
    err: (text) => void (err += text),
  });

describe("pontix tokens create", () => {
  it("prints the secret alone on stdout and everything else on stderr", () => {
    run(["create"], ["--name", "home"]);
    expect(out).toMatch(/^pontix_[A-Za-z0-9_-]{43}\n$/);
    expect(err).toContain("shown once");
    expect(err).not.toContain(out.trim());
    expect(store.verify(out.trim())?.name).toBe("home");
  });

  it("defaults to every module, read only, no expiry", () => {
    run(["create"], ["--name", "a"]);
    expect(store.list()[0]).toMatchObject({ scope: { modules: "*", writes: false } });
    expect(store.list()[0]?.expiresAt).toBeUndefined();
  });

  it("narrows one module by tool and account, and may write and expire", () => {
    run(["create"], ["--name", "a", "--module", "fuel", "--tool", "search", "--tool", "get", "--account", "@primary", "--account", "work", "--write", "--expires", "30d"]);
    expect(store.list()[0]).toMatchObject({
      scope: { modules: { fuel: { tools: ["search", "get"], accounts: ["@primary", "work"] } }, writes: true },
      expiresAt: new Date(NOW + 30 * 86_400_000).toISOString(),
    });
  });

  it("takes several modules when none of them is narrowed", () => {
    run(["create"], ["--name", "a", "--module", "fuel", "--module", "gcal"]);
    expect(store.list()[0]?.scope.modules).toEqual({ fuel: {}, gcal: {} });
  });

  it.each([
    [["--name", "a", "--tool", "x"], /--module/],
    [["--name", "a", "--module", "fuel", "--module", "gcal", "--account", "work"], /exactly one --module/],
    [["--name", "a", "--module", "fuel", "--module", "fuel"], /repeated/],
    [["--name", "a", "--expires", "soon"], /not a duration/],
    [["--name", "a", "--expires", "0d"], /not a duration/],
    [["--name", "a", "--module", "fuel", "--account", "Bad Name"], /accounts/],
    [[], /Name the token/],
    [["--name", "a", "--name", "b"], /once/],
  ])("refuses %j", (flags, message) => {
    expect(() => run(["create"], flags)).toThrow(message);
    expect(out).toBe("");
    expect(store.list()).toEqual([]);
  });
});

describe("pontix tokens list and revoke", () => {
  it("lists without the hash and marks an expired token", () => {
    run(["create"], ["--name", "old", "--expires", "1h"]);
    const secret = out.trim();
    out = "";
    runTokens(["list"], [], { store, now: () => NOW + 2 * 3_600_000, out: (t) => void (out += t), err: () => undefined });
    const listed = JSON.parse(out) as { tokens: Record<string, unknown>[] };
    expect(listed.tokens).toHaveLength(1);
    expect(listed.tokens[0]).toMatchObject({ name: "old", expired: true });
    expect(out).not.toContain(secret);
    expect(out).not.toContain("hash");
  });

  it("revokes by id and says so for an id it does not know", () => {
    run(["create"], ["--name", "a"]);
    const secret = out.trim();
    const id = store.list()[0]?.id as string;
    out = "";
    run(["revoke", id]);
    expect(out).toContain(`Revoked token ${id}`);
    expect(store.verify(secret)).toBeUndefined();
    expect(() => run(["revoke", id])).toThrow(/no token/);
  });

  it("does not list when the file cannot be read, rather than saying there are none", () => {
    writeFileSync(store.path, "not json");
    expect(() => run(["list"])).toThrow(/cannot be read/);
    expect(out).toBe("");
  });

  it("shows usage for anything else", () => {
    expect(() => run([])).toThrow(/Usage/);
    expect(() => run(["revoke"])).toThrow(/Usage/);
    expect(() => run(["list", "extra"])).toThrow(/Usage/);
  });
});
