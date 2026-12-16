import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileLockTimeoutError } from "./file-lock.js";
import {
  parseApiTokenScope,
  scopeAllowsAccount,
  scopeAllowsFile,
  scopeLimitsAccounts,
  scopeSeesTool,
  type ApiTokenScope,
} from "./api-token-scope.js";
import { API_TOKEN_PREFIX, ApiTokenStore, ApiTokensUnreadableError, defaultApiTokensPath, hashApiToken } from "./api-tokens.js";

let dir: string;
let path: string;
let now = Date.parse("2026-12-16T10:00:00Z");

const ALL: ApiTokenScope = { modules: "*", writes: false };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-tokens-"));
  path = join(dir, "api-tokens.json");
  now = Date.parse("2026-12-16T10:00:00Z");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const store = (): ApiTokenStore => new ApiTokenStore(path, { now: () => now });

describe("ApiTokenStore", () => {
  it("makes a secret with the prefix and stores only its hash", () => {
    const { secret, token } = store().create({ name: "home", scope: ALL });
    expect(secret).toMatch(/^pontix_[A-Za-z0-9_-]{43}$/);
    expect(secret.startsWith(API_TOKEN_PREFIX)).toBe(true);

    const text = readFileSync(path, "utf8");
    expect(text).not.toContain(secret);
    expect(text).toContain(hashApiToken(secret));
    expect(token).toMatchObject({ name: "home", createdAt: "2026-12-16T10:00:00.000Z" });
    expect(Object.keys(token)).not.toContain("hash");
  });

  it("writes a file only its owner can read, with no staging file left", () => {
    store().create({ name: "a", scope: ALL });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["api-tokens.json"]);
  });

  it("verifies the secret it gave and nothing close to it", () => {
    const { secret, token } = store().create({ name: "home", scope: ALL });
    expect(store().verify(secret)?.id).toBe(token.id);
    // A last character that differs from the real one, which is random and can be an "A".
    expect(store().verify(`${secret.slice(0, -1)}${secret.endsWith("A") ? "E" : "A"}`)).toBeUndefined();
    expect(store().verify("")).toBeUndefined();
    expect(store().verify("pontix_short")).toBeUndefined();
    expect(store().verify(hashApiToken(secret))).toBeUndefined();
  });

  it("lists tokens without their hash or secret", () => {
    const { secret } = store().create({ name: "a", scope: ALL });
    store().create({ name: "b", scope: { modules: { fuel: { tools: ["search_stations"] } }, writes: true } });
    const listed = store().list();
    expect(listed.map((token) => token.name)).toEqual(["a", "b"]);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(JSON.stringify(listed)).not.toContain("hash");
  });

  it("revokes at once: the next verify, from a store that already read the file, fails", () => {
    const reader = store();
    const { secret, token } = store().create({ name: "a", scope: ALL });
    expect(reader.verify(secret)).toBeDefined();
    expect(store().revoke(token.id)).toBe(true);
    expect(reader.verify(secret)).toBeUndefined();
    expect(store().revoke(token.id)).toBe(false);
  });

  it("sees a token created by another process after the reader looked", () => {
    const reader = store();
    expect(reader.list()).toEqual([]);
    const { secret } = store().create({ name: "later", scope: ALL });
    expect(reader.verify(secret)?.name).toBe("later");
  });

  it("rejects an expired token and accepts it just before", () => {
    const { secret } = store().create({ name: "short", scope: ALL, expiresAt: new Date(now + 1000) });
    now += 999;
    expect(store().verify(secret)).toBeDefined();
    now += 1;
    expect(store().verify(secret)).toBeUndefined();
    // Still listed: revoking it is the owner's call.
    expect(store().list()).toHaveLength(1);
  });

  it("has no valid token when the file is missing", () => {
    expect(store().verify(`${API_TOKEN_PREFIX}${"A".repeat(43)}`)).toBeUndefined();
    expect(store().list()).toEqual([]);
    expect(store().problem()).toBeUndefined();
  });

  it.each([["not json"], ["[]"], ['{"tokens": "x"}'], ['{"version":1}']])("fails closed on %s and never overwrites it", (text) => {
    const { secret } = store().create({ name: "a", scope: ALL });
    writeFileSync(path, text);
    expect(store().verify(secret)).toBeUndefined();
    expect(store().list()).toEqual([]);
    expect(store().problem()).toBeDefined();
    expect(() => store().create({ name: "b", scope: ALL })).toThrow(ApiTokensUnreadableError);
    expect(() => store().revoke("x")).toThrow(ApiTokensUnreadableError);
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("ignores one malformed entry and keeps the others, also when it rewrites the file", () => {
    const good = store().create({ name: "good", scope: ALL });
    const document = JSON.parse(readFileSync(path, "utf8")) as { tokens: unknown[] };
    const extra = store().create({ name: "other", scope: ALL });
    const both = JSON.parse(readFileSync(path, "utf8")) as { tokens: unknown[] };
    const broken = { id: "bad", name: "x", hash: "nothex", createdAt: "now", scope: { modules: "*" } };
    writeFileSync(path, JSON.stringify({ version: 1, tokens: [broken, ...both.tokens] }));

    expect(store().verify(good.secret)?.name).toBe("good");
    expect(store().verify(extra.secret)?.name).toBe("other");
    expect(store().list().map((token) => token.name)).toEqual(["good", "other"]);
    expect(document.tokens).toHaveLength(1);

    store().revoke(extra.token.id);
    const kept = JSON.parse(readFileSync(path, "utf8")) as { tokens: { id: string }[] };
    expect(kept.tokens.map((token) => token.id)).toEqual(["bad", good.token.id]);
  });

  it("ignores a token whose scope has an unknown key, or whose expiry is not a date", () => {
    const { secret, token } = store().create({ name: "a", scope: ALL });
    const text = JSON.parse(readFileSync(path, "utf8")) as { tokens: Record<string, unknown>[] };
    const entry = text.tokens[0] as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ tokens: [{ ...entry, scope: { modules: "*", writes: false, acounts: [] } }] }));
    expect(store().verify(secret)).toBeUndefined();
    writeFileSync(path, JSON.stringify({ tokens: [{ ...entry, expiresAt: "soon" }] }));
    expect(store().verify(secret)).toBeUndefined();
    writeFileSync(path, JSON.stringify({ tokens: [entry] }));
    expect(store().verify(secret)?.id).toBe(token.id);
  });

  it("ignores a repeated id rather than letting one entry stand in for another", () => {
    const first = store().create({ name: "a", scope: ALL });
    const text = JSON.parse(readFileSync(path, "utf8")) as { tokens: Record<string, unknown>[] };
    const entry = text.tokens[0] as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ tokens: [entry, { ...entry, hash: hashApiToken("x"), scope: ALL }] }));
    expect(store().list()).toHaveLength(1);
    expect(store().verify(first.secret)).toBeDefined();
  });

  it("refuses a bad name or scope when creating", () => {
    expect(() => store().create({ name: " ", scope: ALL })).toThrow(/name/);
    expect(() => store().create({ name: "a", scope: { modules: {}, writes: false } })).toThrow(/at least one module/);
    expect(() => store().create({ name: "a", scope: { modules: { fuel: { accounts: ["Bad Name"] } }, writes: false } })).toThrow(/accounts/);
  });
});

describe("what a change does with the lock", () => {
  it("fails with a clear error and writes nothing when another process holds the lock", () => {
    const first = store().create({ name: "kept", scope: ALL });
    const before = readFileSync(path, "utf8");
    // A live holder: this very process, so it is not judged gone.
    writeFileSync(`${path}.lock`, `${process.pid}@${hostname()}:abcdef`);
    const impatient = new ApiTokenStore(path, { now: () => now, lock: { waitMs: 60, pollMs: 10 } });

    expect(() => impatient.create({ name: "blocked", scope: ALL })).toThrow(FileLockTimeoutError);
    expect(() => impatient.revoke(first.token.id)).toThrow(/held by another process/);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(["api-tokens.json", "api-tokens.json.lock"]);
    // And the token still verifies: a refused change took nothing away.
    expect(store().verify(first.secret)?.id).toBe(first.token.id);
  });

  it("takes over a lock whose holder is gone, and lets go of its own", () => {
    writeFileSync(`${path}.lock`, `999999@${hostname()}:abcdef`);
    const gone = new ApiTokenStore(path, { now: () => now, lock: { alive: () => false } });
    gone.create({ name: "after a crash", scope: ALL });
    expect(readdirSync(dir)).toEqual(["api-tokens.json"]);
  });

  it("takes over a lock that is old, and waits for one that is recent", () => {
    writeFileSync(`${path}.lock`, "somebody-else");
    const old = new Date(Date.now() - 120_000);
    utimesSync(`${path}.lock`, old, old);
    store().create({ name: "after an abandoned lock", scope: ALL });
    expect(readdirSync(dir)).toEqual(["api-tokens.json"]);

    writeFileSync(`${path}.lock`, "somebody-else");
    const recent = new ApiTokenStore(path, { lock: { waitMs: 40, pollMs: 10 } });
    expect(() => recent.create({ name: "x", scope: ALL })).toThrow(FileLockTimeoutError);
  });

  it("lets go of the lock when the change fails", () => {
    writeFileSync(path, "not json");
    expect(() => store().create({ name: "x", scope: ALL })).toThrow(ApiTokensUnreadableError);
    expect(readdirSync(dir).sort()).toEqual(["api-tokens.json"]);
  });
});

describe("what read remembers", () => {
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0;

  it.skipIf(asRoot)("does not remember a file it could not read, and reads it once it can", () => {
    const { secret } = store().create({ name: "home", scope: ALL });
    const reader = store();
    expect(reader.verify(secret)).toBeDefined();

    chmodSync(path, 0o000);
    // A new reader sees the unreadable file; the one that had it cached must notice the chmod (ctime) as well.
    expect(reader.verify(secret)).toBeUndefined();
    expect(reader.problem()).toBe("EACCES");

    chmodSync(path, 0o600);
    expect(reader.problem()).toBeUndefined();
    expect(reader.verify(secret)).toBeDefined();
  });

  it("reports the bare cause of an unreadable file, never a message inside a message", () => {
    writeFileSync(path, "{nope");
    expect(store().problem()).toBe("not valid JSON");
    rmSync(path);
    mkdirSync(path);
    const reason = store().problem();
    expect(reason).toBe("EISDIR");
    expect(reason).not.toMatch(/cannot be read|not rewriting/);
  });

  it("offers the entries it ignored", () => {
    const { token } = store().create({ name: "ok", scope: ALL });
    const file = JSON.parse(readFileSync(path, "utf8")) as { tokens: unknown[] };
    writeFileSync(path, JSON.stringify({ version: 1, tokens: [...file.tokens, { id: "x" }, "nope"] }));
    expect(store().list().map((entry) => entry.id)).toEqual([token.id]);
    expect(store().problems()).toEqual([
      { path: "tokens[1]", reason: "has no name, so it is ignored" },
      { path: "tokens[2]", reason: "is not an object, so it is ignored" },
    ]);
  });
});

describe("defaultApiTokensPath", () => {
  it("sits beside panel.json wherever that is", () => {
    expect(defaultApiTokensPath({ PONTIX_PANEL_CONFIG: "/data/state/panel.json" }, "/home/me")).toBe("/data/state/api-tokens.json");
    expect(defaultApiTokensPath({}, "/home/me")).toBe("/home/me/.config/pontix/api-tokens.json");
    expect(defaultApiTokensPath({ PONTIX_API_TOKENS_FILE: "/x/t.json" }, "/home/me")).toBe("/x/t.json");
  });
});

describe("api token scope", () => {
  it("parses the documented shape and defaults writes to false", () => {
    expect(parseApiTokenScope({ modules: "*" })).toEqual({ modules: "*", writes: false });
    expect(parseApiTokenScope({ modules: { fuel: { tools: ["a"], accounts: ["@primary", "work"] } }, writes: true })).toEqual({
      modules: { fuel: { tools: ["a"], accounts: ["@primary", "work"] } },
      writes: true,
    });
  });

  it.each([
    [{ modules: "*", extra: 1 }],
    [{ modules: { fuel: { tool: ["a"] } } }],
    [{ modules: { fuel: { accounts: ["principal!"] } } }],
    [{ modules: { fuel: { tools: [""] } } }],
    [{ modules: { Fuel: {} } }],
    [{ modules: "all" }],
    [{ modules: "*", writes: "yes" }],
    ["*"],
  ])("rejects %j", (value) => {
    expect(typeof parseApiTokenScope(value)).toBe("string");
  });

  it("matches tools by their own name and accounts by slot, as a write grant does", () => {
    const scope = parseApiTokenScope({ modules: { fuel: { tools: ["search"], accounts: ["@primary", "work"] }, gcal: {} } }) as ApiTokenScope;
    expect(scopeSeesTool(scope, "fuel", "search")).toBe(true);
    expect(scopeSeesTool(scope, "fuel", "fuel_search")).toBe(false);
    expect(scopeSeesTool(scope, "gcal", "anything")).toBe(true);
    expect(scopeSeesTool(scope, "wallapop", "search")).toBe(false);
    expect(scopeAllowsAccount(scope, "fuel", "")).toBe(true);
    expect(scopeAllowsAccount(scope, "fuel", "work")).toBe(true);
    expect(scopeAllowsAccount(scope, "fuel", "home")).toBe(false);
    // The primary's current name does not stand in for @primary.
    expect(scopeAllowsAccount(scope, "fuel", "principal")).toBe(false);
    expect(scopeAllowsAccount(scope, "gcal", "home")).toBe(true);
    expect(scopeLimitsAccounts(scope, "fuel")).toBe(true);
    expect(scopeLimitsAccounts(scope, "gcal")).toBe(false);
  });

  it("does not find a module through the prototype", () => {
    const scope = parseApiTokenScope({ modules: { fuel: {} } }) as ApiTokenScope;
    expect(scopeSeesTool(scope, "constructor", "x")).toBe(false);
    expect(scopeSeesTool(scope, "toString", "x")).toBe(false);
  });
});

describe("scopeAllowsFile", () => {
  const scope = (value: unknown): ApiTokenScope => parseApiTokenScope(value) as ApiTokenScope;

  it("reads the module and the account from the area, the primary being the bare module", () => {
    const wide = scope({ modules: { telegram: {} } });
    expect(scopeAllowsFile(wide, "telegram", undefined)).toBe(true);
    expect(scopeAllowsFile(wide, "telegram@work", undefined)).toBe(true);
    expect(scopeAllowsFile(wide, "wallapop", undefined)).toBe(false);
    // A module that merely starts with the name is not the module.
    expect(scopeAllowsFile(wide, "telegram2@work", undefined)).toBe(false);
    expect(scopeAllowsFile(scope({ modules: "*" }), "anything@x", undefined)).toBe(true);
  });

  it("limits by account, strictly", () => {
    const primary = scope({ modules: { telegram: { accounts: ["@primary"] } } });
    expect(scopeAllowsFile(primary, "telegram", undefined)).toBe(true);
    expect(scopeAllowsFile(primary, "telegram@work", undefined)).toBe(false);
    const work = scope({ modules: { telegram: { accounts: ["work"] } } });
    expect(scopeAllowsFile(work, "telegram@work", undefined)).toBe(true);
    expect(scopeAllowsFile(work, "telegram", undefined)).toBe(false);
  });

  it("limits by tool and fails closed when the tool was not recorded", () => {
    const tools = scope({ modules: { telegram: { tools: ["download_media"] } } });
    expect(scopeAllowsFile(tools, "telegram", "download_media")).toBe(true);
    expect(scopeAllowsFile(tools, "telegram", "other")).toBe(false);
    expect(scopeAllowsFile(tools, "telegram", undefined)).toBe(false);
  });
});
