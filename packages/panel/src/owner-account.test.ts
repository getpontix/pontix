import { mkdirSync, mkdtempSync, symlinkSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OwnerAccountStore,
  checkCredentials,
  ownerAccountPath,
  usernameKey,
  validatePassword,
  validateUsername,
} from "./owner-account.js";

/**
 * The account file decides who may sign in, and later whether a panel is open to
 * be claimed. What is pinned here: the file never holds the password, creation
 * has one winner, and a file we cannot vouch for is never read as "absent".
 */

const PASSWORD = "correct horse battery";
let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-owner-"));
  path = ownerAccountPath(join(dir, "panel.json"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function validDocument(): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("owner account store", () => {
  it("sits beside the panel config", () => {
    expect(path).toBe(join(dir, "owner.json"));
  });

  it("is absent before anything is created", () => {
    expect(new OwnerAccountStore(path).read()).toEqual({ state: "absent" });
  });

  it("round-trips a created account, written 0600", async () => {
    const store = new OwnerAccountStore(path);
    const created = await store.create("  Ana  ", PASSWORD);

    expect(created.ok).toBe(true);
    const read = store.read();
    expect(read.state).toBe("valid");
    if (read.state === "valid") {
      expect(read.record.username).toBe("Ana");
      expect(read.record.version).toBe(1);
      expect(read.record.scrypt).toEqual({ N: 16384, r: 8, p: 1, keylen: 64 });
      expect(await checkCredentials(read.record, "ana", PASSWORD)).toBe(true);
    }
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("never writes the password, and leaves no temp file behind", async () => {
    await new OwnerAccountStore(path).create("ana", PASSWORD);

    expect(readFileSync(path, "utf8")).not.toContain(PASSWORD);
    expect(readdirSync(dir)).toEqual(["owner.json"]);
  });

  it("has exactly one winner when two creates race", async () => {
    const store = new OwnerAccountStore(path);
    const results = await Promise.all([
      store.create("first", PASSWORD),
      store.create("second", "another long password"),
      new OwnerAccountStore(path).create("third", "yet another long password"),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.error === "already_exists")).toHaveLength(2);
    const read = store.read();
    expect(read.state).toBe("valid");
    expect(readdirSync(dir)).toEqual(["owner.json"]);
  });

  it("refuses to create over an existing account, even a corrupt one", async () => {
    writeFileSync(path, "{ not json");
    const result = await new OwnerAccountStore(path).create("ana", PASSWORD);

    expect(result).toEqual({ ok: false, error: "already_exists" });
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });

  it("replaces the password atomically, keeping the name with a new salt", async () => {
    const store = new OwnerAccountStore(path);
    await store.create("Ana", PASSWORD);
    const before = validDocument();

    const replaced = await new OwnerAccountStore(path).replacePassword("a brand new password");

    expect(replaced.ok).toBe(true);
    const after = validDocument();
    expect(after["username"]).toBe("Ana");
    expect(after["salt"]).not.toBe(before["salt"]);
    expect(after["hash"]).not.toBe(before["hash"]);
    expect(after["createdAt"]).toBe(before["createdAt"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["owner.json"]);
  });

  it("will not replace the password of an account that is missing or unreadable", async () => {
    expect(await new OwnerAccountStore(path).replacePassword(PASSWORD)).toEqual({ ok: false, error: "no_account" });
    writeFileSync(path, "garbage");
    expect(await new OwnerAccountStore(path).replacePassword(PASSWORD)).toEqual({ ok: false, error: "unreadable" });
  });
});

describe("a file we cannot vouch for is never absent", () => {
  async function good(): Promise<Record<string, unknown>> {
    await new OwnerAccountStore(path).create("ana", PASSWORD);
    const document = validDocument();
    rmSync(path);
    return document;
  }

  function stateOf(document: unknown): string {
    writeFileSync(path, typeof document === "string" ? document : JSON.stringify(document));
    return new OwnerAccountStore(path).read().state;
  }

  it("treats corrupt, truncated and empty files as invalid", async () => {
    const document = await good();
    const text = JSON.stringify(document);

    expect(stateOf("")).toBe("invalid");
    expect(stateOf("{ not json")).toBe("invalid");
    expect(stateOf(text.slice(0, text.length / 2))).toBe("invalid");
    expect(stateOf("[]")).toBe("invalid");
    expect(stateOf("null")).toBe("invalid");
  });

  it("treats a directory in its place as invalid", () => {
    mkdirSync(path);

    expect(new OwnerAccountStore(path).read().state).toBe("invalid");
  });

  it("treats a dangling symlink as invalid, not absent", () => {
    symlinkSync(join(dir, "gone.json"), path);

    expect(new OwnerAccountStore(path).read()).toEqual({ state: "invalid", reason: "dangling symlink" });
  });

  it("treats an oversized file as invalid", () => {
    writeFileSync(path, " ".repeat(10_000));

    expect(new OwnerAccountStore(path).read()).toEqual({ state: "invalid", reason: "too large" });
  });

  it("rejects scrypt parameters that could exhaust memory or weaken the hash", async () => {
    const document = await good();
    const withScrypt = (scrypt: Record<string, unknown>): Record<string, unknown> => ({
      ...document,
      scrypt: { ...(document["scrypt"] as object), ...scrypt },
    });

    expect(stateOf(document)).toBe("valid");
    expect(stateOf(withScrypt({ N: 2 ** 30 }))).toBe("invalid");
    expect(stateOf(withScrypt({ N: 2 ** 17, r: 16 }))).toBe("invalid");
    expect(stateOf(withScrypt({ N: 1024 }))).toBe("invalid");
    expect(stateOf(withScrypt({ N: 16385 }))).toBe("invalid");
    expect(stateOf(withScrypt({ p: 1000 }))).toBe("invalid");
    expect(stateOf(withScrypt({ keylen: 100000 }))).toBe("invalid");
    expect(stateOf(withScrypt({ N: "16384" }))).toBe("invalid");
  });

  it("rejects a mismatched hash, a bad salt, a wrong version and a bad name", async () => {
    const document = await good();

    expect(stateOf({ ...document, hash: "abcd" })).toBe("invalid");
    expect(stateOf({ ...document, hash: "z".repeat(128) })).toBe("invalid");
    expect(stateOf({ ...document, salt: "ab" })).toBe("invalid");
    expect(stateOf({ ...document, version: 2 })).toBe("invalid");
    expect(stateOf({ ...document, username: "" })).toBe("invalid");
    expect(stateOf({ ...document, username: " padded " })).toBe("invalid");
  });
});

describe("validation", () => {
  it("trims the username and bounds it to 1 to 64 characters", () => {
    expect(validateUsername("  ana ")).toEqual({ ok: true, username: "ana" });
    expect(validateUsername("   ")).toEqual({ ok: false, error: "username_empty" });
    expect(validateUsername("a".repeat(64)).ok).toBe(true);
    expect(validateUsername("a".repeat(65))).toEqual({ ok: false, error: "username_too_long" });
  });

  it("refuses control characters in the username", () => {
    expect(validateUsername("an\na")).toEqual({ ok: false, error: "username_invalid_characters" });
    expect(validateUsername("an\u0000a")).toEqual({ ok: false, error: "username_invalid_characters" });
    expect(validateUsername("an\u2028a")).toEqual({ ok: false, error: "username_invalid_characters" });
  });

  it("compares usernames case-insensitively after NFKC", () => {
    expect(usernameKey("ANA")).toBe(usernameKey("ana"));
    // Full-width letters are the same name once normalised.
    expect(usernameKey("\uFF21na")).toBe(usernameKey("ana"));
  });

  it("holds the password to 12 to 1024 characters and does not trim it", () => {
    expect(validatePassword("a".repeat(11))).toBe("password_too_short");
    expect(validatePassword("a".repeat(12))).toBeUndefined();
    expect(validatePassword("a".repeat(1024))).toBeUndefined();
    expect(validatePassword("a".repeat(1025))).toBe("password_too_long");
    // Eleven letters and a space is twelve characters: the space counts.
    expect(validatePassword("a".repeat(11) + " ")).toBeUndefined();
  });

  it("returns typed errors from create without echoing the password", async () => {
    const store = new OwnerAccountStore(path);
    const short = await store.create("ana", "zq-short");

    expect(short).toEqual({ ok: false, error: "password_too_short" });
    expect(JSON.stringify(short)).not.toContain("zq-short");
    expect(await store.create("", PASSWORD)).toEqual({ ok: false, error: "username_empty" });
    expect(store.read().state).toBe("absent");
  });

  it("does not trim the password when hashing it", async () => {
    const store = new OwnerAccountStore(path);
    await store.create("ana", ` ${PASSWORD}`);
    const read = store.read();

    expect(read.state).toBe("valid");
    if (read.state === "valid") {
      expect(await checkCredentials(read.record, "ana", ` ${PASSWORD}`)).toBe(true);
      expect(await checkCredentials(read.record, "ana", PASSWORD)).toBe(false);
    }
  });
});
