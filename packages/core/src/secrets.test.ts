import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { spawn } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveCredentials } from "./credentials.js";
import { mcpSecretModule } from "./mcp-servers.js";
import { SecretStore, resolveSecretKey } from "./secrets.js";

// Lets a test make `link` or `rename` fail the way a filesystem without hard
// links would; everything else is the real module.
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, linkSync: vi.fn(actual.linkSync), renameSync: vi.fn(actual.renameSync) };
});
const { linkSync: realLink, renameSync: realRename } = await vi.importActual<typeof import("node:fs")>("node:fs");

/**
 * This file handles somebody's real supermarket password, so what is tested is
 * mostly what must never happen: a plaintext value on disk, a value that
 * decrypts under the wrong key, a value that can be moved from one connector's
 * slot to another's, or a store that quietly falls back to no encryption at all.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

let dir: string;
let path: string;
const open = (key = KEY) => SecretStore.open(path, key);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conduit-secrets-"));
  path = join(dir, "secrets.json");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("keeping a credential", () => {
  it("gives back what was put in", () => {
    const store = open();
    store.set("mercadona", "password", "hunter2");

    expect(store.get("mercadona", "password")).toBe("hunter2");
  });

  it("survives being closed and opened again", () => {
    open().set("mercadona", "password", "hunter2");

    expect(open().get("mercadona", "password")).toBe("hunter2");
  });

  it("never writes the value to disk", () => {
    // The one thing this file exists to prevent.
    open().set("mercadona", "password", "hunter2");

    const raw = readFileSync(path, "utf8");

    expect(raw).not.toContain("hunter2");
    expect(raw).toContain("mercadona");
    expect(raw).toContain("password");
  });

  it("is readable only by its owner", () => {
    open().set("mercadona", "password", "hunter2");

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("keeps values from different connectors apart", () => {
    const store = open();
    store.set("mercadona", "password", "one");
    store.set("playtomic", "password", "two");

    expect(store.get("mercadona", "password")).toBe("one");
    expect(store.get("playtomic", "password")).toBe("two");
  });
});

describe("the wrong key", () => {
  it("cannot read what the right one wrote", () => {
    open().set("mercadona", "password", "hunter2");

    expect(open(OTHER).get("mercadona", "password")).toBeUndefined();
  });

  it("says so rather than throwing on the first read", () => {
    // A store written under a different key must leave one module unavailable
    // with its own diagnostic, not take the whole server down at startup.
    open().set("mercadona", "password", "hunter2");

    const wrong = open(OTHER);

    expect(wrong.readable()).toBe(false);
    expect(() => wrong.get("mercadona", "password")).not.toThrow();
  });

  it("reports an empty store as readable, because nothing could fail", () => {
    expect(open(OTHER).readable()).toBe(true);
  });
});

describe("a value moved to another slot", () => {
  it("refuses to decrypt", () => {
    // Without binding each value to where it lives, somebody who can write
    // this file could put one connector's password into another's slot and
    // have it decrypt cleanly. This is that attack.
    open().set("mercadona", "password", "hunter2");
    const file = JSON.parse(readFileSync(path, "utf8")) as {
      secrets: Record<string, Record<string, string>>;
    };
    const stolen = file.secrets["mercadona"]?.["password"] as string;
    file.secrets["playtomic"] = { password: stolen };
    writeFileSync(path, JSON.stringify(file));

    const store = open();

    expect(store.get("mercadona", "password")).toBe("hunter2");
    expect(store.get("playtomic", "password")).toBeUndefined();
  });

  it("refuses a value moved to another field of the same connector", () => {
    open().set("mercadona", "password", "hunter2");
    const file = JSON.parse(readFileSync(path, "utf8")) as {
      secrets: Record<string, Record<string, string>>;
    };
    file.secrets["mercadona"]!["email"] = file.secrets["mercadona"]!["password"] as string;
    writeFileSync(path, JSON.stringify(file));

    expect(open().get("mercadona", "email")).toBeUndefined();
  });
});

describe("refusing to pretend", () => {
  it("will not open without a key", () => {
    // Falling back to plaintext because a variable was unset would be the
    // worst of both: the appearance of encryption and none of it.
    for (const key of [undefined, "", "   "]) {
      expect(() => SecretStore.open(path, key), String(key)).toThrow(/PONTIX_SECRET_KEY/);
    }
  });

  it("will not open with a key short enough to guess", () => {
    expect(() => SecretStore.open(path, "hunter2")).toThrow(/at least 16 characters/);
  });

  it("will not open a file that is not one of ours", () => {
    writeFileSync(path, JSON.stringify({ some: "other file" }));

    expect(() => open()).toThrow(/not a pontix credential store/);
  });
});

describe("reporting without revealing", () => {
  it("names the fields it holds and never their values", () => {
    const store = open();
    store.set("mercadona", "email", "me@example.test");
    store.set("mercadona", "password", "hunter2");

    expect(store.modules()).toEqual(["mercadona"]);
    expect(store.fieldsFor("mercadona")).toEqual(["email", "password"]);
    expect(JSON.stringify(store.fieldsFor("mercadona"))).not.toContain("hunter2");
  });

  it("forgets one field, or a whole connector", () => {
    const store = open();
    store.set("mercadona", "email", "me@example.test");
    store.set("mercadona", "password", "hunter2");

    store.forget("mercadona", "password");
    expect(store.fieldsFor("mercadona")).toEqual(["email"]);

    store.forget("mercadona");
    expect(store.modules()).toEqual([]);
  });

  it("says whether a store exists without needing the key", () => {
    expect(SecretStore.exists(path)).toBe(false);
    open().set("mercadona", "password", "hunter2");
    expect(SecretStore.exists(path)).toBe(true);
  });
});

describe("resolving a connector's credentials", () => {
  const spec = {
    fields: [
      { name: "email", env: "PONTIX_FAKE_EMAIL", description: "", secret: false, required: true },
      { name: "password", env: "PONTIX_FAKE_PASSWORD", description: "", secret: true, required: true },
    ],
  };

  it("prefers the store over the environment", () => {
    const store = open();
    store.set("fake", "password", "from-the-store");

    const resolved = resolveCredentials(
      spec,
      { PONTIX_FAKE_EMAIL: "me@example.test", PONTIX_FAKE_PASSWORD: "from-the-environment" },
      "fake",
      store,
    );

    expect(resolved["password"]).toBe("from-the-store");
    // And the environment still answers what the store does not hold, which is
    // the whole compatibility story: nothing already configured breaks.
    expect(resolved["email"]).toBe("me@example.test");
  });

  it("works with no store at all, exactly as before", () => {
    const resolved = resolveCredentials(spec, {
      PONTIX_FAKE_EMAIL: "me@example.test",
      PONTIX_FAKE_PASSWORD: "hunter2",
    });

    expect(resolved["password"]).toBe("hunter2");
  });

  it("still reports what is missing from both", () => {
    const store = open();
    store.set("fake", "email", "me@example.test");

    expect(() => resolveCredentials(spec, {}, "fake", store)).toThrow(
      /Missing required credentials: PONTIX_FAKE_PASSWORD/,
    );
  });
});

describe("never encrypting the same thing the same way twice", () => {
  it("produces a different ciphertext each time", () => {
    // AES-GCM with a reused nonce is not weakened, it is broken: two values
    // sealed under the same key and IV leak their difference, and the
    // authentication tag stops being an authentication tag. A test that only
    // checks the value comes back out cannot see that, which is why this one
    // looks at the file.
    const store = open();
    store.set("mercadona", "password", "hunter2");
    const first = readFileSync(path, "utf8");
    store.set("mercadona", "password", "hunter2");
    const second = readFileSync(path, "utf8");

    expect(second).not.toBe(first);
    expect(store.get("mercadona", "password")).toBe("hunter2");
  });

  it("gives two identical values different ciphertexts", () => {
    const store = open();
    store.set("mercadona", "email", "same@example.test");
    store.set("playtomic", "email", "same@example.test");

    const file = JSON.parse(readFileSync(path, "utf8")) as {
      secrets: Record<string, Record<string, string>>;
    };

    expect(file.secrets["mercadona"]?.["email"]).not.toBe(file.secrets["playtomic"]?.["email"]);
  });
});

describe("finding the key when more than one process needs it", () => {
  let dir: string;
  let keyFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "conduit-key-"));
    keyFile = join(dir, "key");
  });

  it("reads it from a file, which is the point of having one", () => {
    writeFileSync(keyFile, "0123456789abcdef0123456789abcdef\n");

    expect(resolveSecretKey({ keyFile })).toBe("0123456789abcdef0123456789abcdef");
  });

  it("falls back to the default key file only when nothing else names a key", () => {
    writeFileSync(keyFile, "0123456789abcdef0123456789abcdef\n");
    const missing = join(dir, "absent");

    expect(resolveSecretKey({ defaultKeyFile: keyFile })).toBe("0123456789abcdef0123456789abcdef");
    // A variable, or a named file, wins: the default never overrides a choice.
    expect(resolveSecretKey({ key: "from-the-variable", defaultKeyFile: keyFile })).toBe("from-the-variable");
    // No file there is no key, not an error.
    expect(resolveSecretKey({ defaultKeyFile: missing })).toBeUndefined();
  });

  describe("a default key file nobody asked for never makes a command fail", () => {
    let spy: { mockRestore(): void } | undefined;
    const quiet = () => {
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      spy = stderr;
      return stderr;
    };
    afterEach(() => spy?.mockRestore());

    it("is passed over when it sits beside the store, while a named one is refused", () => {
      const stderr = quiet();
      writeFileSync(keyFile, "0123456789abcdef0123456789abcdef\n");
      const secretsPath = join(dir, "secrets.json");

      expect(resolveSecretKey({ defaultKeyFile: keyFile, secretsPath })).toBeUndefined();
      expect(() => resolveSecretKey({ keyFile, secretsPath })).toThrow(/same directory/);
      // Said on stderr, and never with the key in it.
      expect(String(stderr.mock.calls[0]?.[0])).toContain("Ignoring the default key file");
      expect(String(stderr.mock.calls[0]?.[0])).not.toContain("0123456789abcdef");
    });

    it("is passed over when it is empty, while a named one is refused", () => {
      quiet();
      writeFileSync(keyFile, "  \n");

      expect(resolveSecretKey({ defaultKeyFile: keyFile })).toBeUndefined();
      expect(() => resolveSecretKey({ keyFile })).toThrow(/empty/);
    });

    it("is passed over when it cannot be read, while a named one is refused", () => {
      quiet();
      // A directory exists but cannot be read as a file.
      expect(resolveSecretKey({ defaultKeyFile: dir })).toBeUndefined();
      expect(() => resolveSecretKey({ keyFile: dir })).toThrow(/Cannot read/);
    });

    it("is passed over when absent, silently", () => {
      const stderr = quiet();

      expect(resolveSecretKey({ defaultKeyFile: join(dir, "absent") })).toBeUndefined();
      expect(stderr).not.toHaveBeenCalled();
    });
  });

  it("uses the variable when no file was configured", () => {
    expect(resolveSecretKey({ key: "  spaced  " })).toBe("spaced");
    expect(resolveSecretKey({})).toBeUndefined();
    expect(resolveSecretKey({ key: "" })).toBeUndefined();
  });

  it("accepts both when they agree, because one may simply be exported too", () => {
    writeFileSync(keyFile, "same-key-value\n");

    expect(resolveSecretKey({ key: "same-key-value", keyFile })).toBe("same-key-value");
  });

  it("refuses two keys that disagree rather than picking one", () => {
    // Whichever won, the other set of stored credentials would become
    // unreadable — and nothing would say why.
    writeFileSync(keyFile, "from-the-file");

    expect(() => resolveSecretKey({ key: "from-the-variable", keyFile })).toThrow(
      /different keys/,
    );
  });

  it("refuses a key file sitting beside the store it opens", () => {
    // The whole claim is that a stolen `secrets.json` is useless without the
    // key. A key in the directory that gets backed up with it is not a
    // weaker version of that claim, it is the absence of it.
    writeFileSync(keyFile, "k");

    expect(() =>
      resolveSecretKey({ keyFile, secretsPath: join(dir, "secrets.json") }),
    ).toThrow(/same directory/);
  });

  it("allows a key file anywhere else", () => {
    writeFileSync(keyFile, "k");

    expect(resolveSecretKey({ keyFile, secretsPath: join(dir, "store", "secrets.json") })).toBe("k");
  });

  it("says which file it could not read, rather than failing vaguely", () => {
    expect(() => resolveSecretKey({ keyFile: join(dir, "absent") })).toThrow(/Cannot read the key file/);
    writeFileSync(keyFile, "   \n");
    expect(() => resolveSecretKey({ keyFile })).toThrow(/is empty/);
  });
});

describe("named accounts", () => {
  it("keeps the primary account where it always was and another under module@account", () => {
    const store = open();
    store.set("wallapop", "token", "primary-value");
    store.set("wallapop", "token", "work-value", "work");

    expect(store.get("wallapop", "token")).toBe("primary-value");
    expect(store.get("wallapop", "token", "work")).toBe("work-value");
    const raw = JSON.parse(readFileSync(path, "utf8")) as { version: number; secrets: Record<string, unknown> };
    expect(raw.version).toBe(1);
    expect(Object.keys(raw.secrets).sort()).toEqual(["wallapop", "wallapop@work"]);
  });

  it("reads a file written before accounts existed, unchanged", () => {
    // Built by hand the way the old code sealed a value: AAD is "module:field".
    const salt = randomBytes(16);
    const key = scryptSync(KEY, salt, 32, { N: 1 << 15, maxmem: 64 * 1024 * 1024 });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("mercadona:password", "utf8"));
    const body = Buffer.concat([cipher.update("hunter2", "utf8"), cipher.final()]);
    const sealed = [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64")).join(".");
    writeFileSync(
      path,
      JSON.stringify({ version: 1, salt: salt.toString("base64"), secrets: { mercadona: { password: sealed } } }),
    );

    const store = open();
    expect(store.get("mercadona", "password")).toBe("hunter2");
    expect(store.accountsFor("mercadona")).toEqual([]);
    expect(store.readable()).toBe(true);
    expect(store.modules()).toEqual(["mercadona"]);
  });

  it("binds ciphertext to its account, so it cannot be moved between accounts", () => {
    open().set("wallapop", "token", "work-value", "work");
    const raw = JSON.parse(readFileSync(path, "utf8")) as { secrets: Record<string, Record<string, string>> };
    const sealed = raw.secrets["wallapop@work"]?.["token"] as string;
    const moved = { ...raw, secrets: { ...raw.secrets, "wallapop@home": { token: sealed }, wallapop: { token: sealed } } };
    writeFileSync(path, JSON.stringify(moved));

    const store = open();
    expect(store.get("wallapop", "token", "home")).toBeUndefined();
    expect(store.get("wallapop", "token")).toBeUndefined();
    expect(store.get("wallapop", "token", "work")).toBe("work-value");
  });

  it("lists the non-primary accounts of a module, sorted, and only its own", () => {
    const store = open();
    store.set("wallapop", "token", "a");
    store.set("wallapop", "token", "b", "work");
    store.set("wallapop", "token", "c", "alt");
    store.set("duin", "token", "d", "other");

    expect(store.accountsFor("wallapop")).toEqual(["alt", "work"]);
    expect(store.modules()).toEqual(["duin", "wallapop"]);
  });

  it("lists field names per account, names only", () => {
    const store = open();
    store.set("wallapop", "token", "a");
    store.set("wallapop", "email", "b", "work");

    expect(store.fieldsFor("wallapop")).toEqual(["token"]);
    expect(store.fieldsFor("wallapop", "work")).toEqual(["email"]);
  });

  it("forgets one account without touching the others", () => {
    const store = open();
    store.set("wallapop", "token", "a");
    store.set("wallapop", "token", "b", "work");

    store.forget("wallapop", undefined, "work");

    expect(store.get("wallapop", "token", "work")).toBeUndefined();
    expect(store.accountsFor("wallapop")).toEqual([]);
    expect(store.get("wallapop", "token")).toBe("a");
  });

  it("refuses an account name that is not one", () => {
    expect(() => open().set("wallapop", "token", "x", "Work")).toThrow(/not an account name/);
    expect(() => open().set("wallapop", "token", "x", "a@b")).toThrow(/not an account name/);
  });

  it("refuses an invalid account name on the read paths too", () => {
    const store = open();
    expect(() => store.get("wallapop", "token", "a@b")).toThrow(/not an account name/);
    expect(() => store.fieldsFor("wallapop", "Work")).toThrow(/not an account name/);
    expect(() => store.forget("wallapop", undefined, "my-work")).toThrow(/not an account name/);
  });

  it("detects a wrong key when only another account is stored", () => {
    open().set("wallapop", "token", "x", "work");
    expect(open(OTHER).readable()).toBe(false);
  });

  it("feeds resolveCredentials a named account from the store", () => {
    const store = open();
    store.set("x", "token", "primary");
    store.set("x", "token", "work-token", "work");
    const spec = {
      fields: [{ name: "token", env: "PONTIX_X_TOKEN", description: "", secret: true, required: true }],
    };

    expect(resolveCredentials(spec, {}, "x", store)).toEqual({ token: "primary" });
    expect(resolveCredentials(spec, {}, "x", store, "work")).toEqual({ token: "work-token" });
  });
});

describe("writing from more than one instance", () => {
  it("keeps both writers' fields when two long-lived instances write different ones", () => {
    const first = open();
    const second = open();

    first.set("mercadona", "user", "ana");
    second.set("mercadona", "password", "hunter2");

    const reopened = open();
    expect(reopened.get("mercadona", "user")).toBe("ana");
    expect(reopened.get("mercadona", "password")).toBe("hunter2");
  });

  it("sees another writer's change without writing anything itself", () => {
    // The panel's shape: it opens the store once, and `pontix login` writes it.
    const reader = open();
    expect(reader.fieldsFor("telegram")).toEqual([]);

    open().set("telegram", "session", "s1");
    expect(reader.fieldsFor("telegram")).toEqual(["session"]);
    expect(reader.get("telegram", "session")).toBe("s1");
    expect(reader.modules()).toEqual(["telegram"]);

    open().forget("telegram");
    expect(reader.fieldsFor("telegram")).toEqual([]);
  });

  it("keeps its last snapshot when the file is replaced by one it cannot read", () => {
    const reader = open();
    reader.set("a", "token", "one");
    writeFileSync(path, "not json");

    expect(reader.get("a", "token")).toBe("one");
  });

  it("sees the other writer's change in its own reads after writing", () => {
    const first = open();
    const second = open();
    first.set("a", "token", "one");

    second.set("b", "token", "two");

    expect(second.get("a", "token")).toBe("one");
  });

  it("forgets only its own field, neither resurrecting nor dropping another's", () => {
    const seed = open();
    seed.set("x", "keep", "1");
    seed.set("x", "drop", "2");
    const stale = open();
    const other = open();
    other.set("x", "added", "3");

    stale.forget("x", "drop");

    const reopened = open();
    expect(reopened.fieldsFor("x")).toEqual(["added", "keep"]);
  });

  it("does not bring back a field another writer already forgot", () => {
    const seed = open();
    seed.set("x", "gone", "1");
    const stale = open();
    open().forget("x", "gone");

    stale.set("x", "other", "2");

    expect(open().fieldsFor("x")).toEqual(["other"]);
  });

  it("leaves no lock behind, also when the write fails", () => {
    const store = open();
    store.set("x", "a", "1");
    expect(existsSync(`${path}.lock`)).toBe(false);

    writeFileSync(path, "not json");
    expect(() => store.set("x", "b", "2")).toThrow();
    expect(existsSync(`${path}.lock`)).toBe(false);
  });
});

describe("the write lock", () => {
  const lock = () => `${path}.lock`;

  it("breaks a lock whose holder is gone", () => {
    writeFileSync(lock(), "999999999\n");

    open().set("x", "a", "1");

    expect(open().get("x", "a")).toBe("1");
    expect(existsSync(lock())).toBe(false);
  });

  it("breaks a lock that is older than any write could take", () => {
    writeFileSync(lock(), `${process.pid}\n`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock(), old, old);

    open().set("x", "a", "1");

    expect(open().get("x", "a")).toBe("1");
  });

  it("waits for a live holder and writes once it lets go", async () => {
    writeFileSync(lock(), `${process.pid}\n`);
    const holder = spawn(process.execPath, [
      "-e",
      `setTimeout(() => require("fs").unlinkSync(${JSON.stringify(lock())}), 300)`,
    ]);
    const exited = new Promise((done) => holder.on("exit", done));

    const started = Date.now();
    open().set("x", "a", "1");

    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    expect(open().get("x", "a")).toBe("1");
    await exited;
  });

  it("gives up with a clear error when a live holder never lets go", () => {
    writeFileSync(lock(), `${process.pid}\n`);

    expect(() => SecretStore.open(path, KEY, { lockTimeoutMs: 100 }).set("x", "a", "1")).toThrow(
      /Timed out after 100 ms waiting for .*secrets\.json\.lock/,
    );
    expect(existsSync(lock())).toBe(true);
  });
});

describe("two instances opened before the file exists", () => {
  it("both survive, though each drew its own salt", () => {
    const first = open();
    const second = open();

    first.set("a", "token", "one");
    second.set("b", "token", "two");

    const reopened = open();
    expect(reopened.get("a", "token")).toBe("one");
    expect(reopened.get("b", "token")).toBe("two");
    expect(reopened.readable()).toBe(true);
  });
});

describe("the lock under interleaving", () => {
  const lock = () => `${path}.lock`;
  const staleLock = () => {
    writeFileSync(lock(), "999999999:dead\n");
  };

  it("does not take a live lock that replaced the stale one it was about to break", () => {
    staleLock();
    const waiter = SecretStore.open(path, KEY, {
      lockTimeoutMs: 100,
      hooks: {
        staleJudged: () => {
          // Another writer broke the stale lock and took a fresh one.
          rmSync(lock());
          writeFileSync(lock(), `${process.pid}:fresh\n`);
        },
      },
    });

    expect(() => waiter.set("x", "a", "1")).toThrow(/Timed out/);
    expect(readFileSync(lock(), "utf8")).toBe(`${process.pid}:fresh\n`);
  });

  it("lets two breakers of one stale lock take it one after the other", () => {
    staleLock();
    const inside: string[] = [];
    const second = SecretStore.open(path, KEY, {
      hooks: { locked: () => inside.push("second") },
    });
    const first = SecretStore.open(path, KEY, {
      hooks: {
        staleJudged: () => second.set("x", "b", "2"), // breaks it, writes, releases
        locked: () => inside.push("first"),
      },
    });

    first.set("x", "a", "1");

    expect(inside).toEqual(["second", "first"]);
    const reopened = open();
    expect(reopened.get("x", "a")).toBe("1");
    expect(reopened.get("x", "b")).toBe("2");
    expect(existsSync(lock())).toBe(false);
  });

  it("does not release a lock that is no longer its own", () => {
    const foreign = `${process.pid}:someone-else\n`;
    const store = SecretStore.open(path, KEY, {
      hooks: { locked: () => writeFileSync(lock(), foreign) },
    });

    store.set("x", "a", "1");

    expect(readFileSync(lock(), "utf8")).toBe(foreign);
  });
});

describe("restoring a live lock that was swapped in after the stale judgment", () => {
  const lock = () => `${path}.lock`;
  const fresh = `${process.pid}:fresh\n`;
  const asides = () => readdirSync(join(path, "..")).filter((name) => name.includes(".lock.stale-"));
  const swapIn = () => {
    rmSync(lock());
    writeFileSync(lock(), fresh);
  };
  const unsupported = () => Object.assign(new Error("hard links are not supported"), { code: "EPERM" });

  beforeEach(() => {
    writeFileSync(lock(), "999999999:dead\n");
  });
  afterEach(() => {
    // mockReset drops queued once-implementations too; put the real ones back.
    vi.mocked(linkSync).mockReset().mockImplementation(realLink);
    vi.mocked(renameSync).mockReset().mockImplementation(realRename);
  });

  it("falls back to a rename when hard links are unsupported, keeping the holder's lock", () => {
    vi.mocked(linkSync).mockImplementationOnce(() => {
      throw unsupported();
    });
    const waiter = SecretStore.open(path, KEY, {
      lockTimeoutMs: 100,
      hooks: { staleJudged: swapIn },
    });

    expect(() => waiter.set("x", "a", "1")).toThrow(/Timed out/);
    expect(readFileSync(lock(), "utf8")).toBe(fresh);
    expect(asides()).toEqual([]);
  });

  it("keeps the aside copy and says so when neither link nor rename can restore it", () => {
    vi.mocked(linkSync).mockImplementationOnce(() => {
      throw unsupported();
    });
    vi.mocked(renameSync)
      .mockImplementationOnce((from, to) => realRename(from, to)) // moving the stale lock aside
      .mockImplementationOnce(() => {
        throw unsupported();
      });
    const waiter = SecretStore.open(path, KEY, { hooks: { staleJudged: swapIn } });

    expect(() => waiter.set("x", "a", "1")).toThrow(/Could not put back the live lock/);
    const kept = asides();
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(path, "..", kept[0] as string), "utf8")).toBe(fresh);
  });
});

describe("a lock with nothing usable in it", () => {
  const lock = () => `${path}.lock`;
  const age = (seconds: number) => {
    const then = new Date(Date.now() - seconds * 1_000);
    utimesSync(lock(), then, then);
  };

  it("breaks an empty lock once it is older than a holder could take to write its token", () => {
    writeFileSync(lock(), "");
    age(3); // far below the 30 s general staleness

    SecretStore.open(path, KEY).set("x", "a", "1");

    expect(open().get("x", "a")).toBe("1");
  });

  it("breaks an unparsable lock the same way", () => {
    writeFileSync(lock(), "not a pid\n");
    age(3);

    SecretStore.open(path, KEY).set("x", "a", "1");

    expect(open().get("x", "a")).toBe("1");
  });

  it("waits on a fresh empty lock, since its holder is a moment away", () => {
    writeFileSync(lock(), "");

    expect(() => SecretStore.open(path, KEY, { lockTimeoutMs: 100 }).set("x", "a", "1")).toThrow(/Timed out/);
    expect(existsSync(lock())).toBe(true);
  });
});

describe("the MCP secret namespace", () => {
  it("accepts mcp.<id> as a module, which no connector id can be, and keeps it apart from <id>", () => {
    const dir = mkdtempSync(join(tmpdir(), "pontix-mcp-secrets-"));
    try {
      const store = SecretStore.open(join(dir, "secrets.json"), "k".repeat(40));
      store.set("dokploy", "TOKEN", "connector-value");
      store.set(mcpSecretModule("dokploy"), "TOKEN", "server-value");
      expect(store.get("dokploy", "TOKEN")).toBe("connector-value");
      expect(store.get("mcp.dokploy", "TOKEN")).toBe("server-value");
      expect(() => store.set("mcp.Bad", "TOKEN", "x")).toThrow(/not a module name/);
      expect(() => store.set("mcp.", "TOKEN", "x")).toThrow(/not a module name/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("changing several fields in one write", () => {
  it("sets and forgets in the same step, deciding from what is on disk", () => {
    const store = open();
    store.set("ci", "serverUrl", "https://a.example.com/");
    store.set("ci", "token", "old");
    // Another process writes between this instance's open and its update.
    open().set("ci", "extra", "x");

    const applied = store.update("ci", undefined, (read) => {
      expect(read("token")).toBe("old");
      expect(read("extra")).toBe("x");
      return { set: { serverUrl: "https://b.example.com/" }, forget: ["token"] };
    });
    expect(applied.forget).toEqual(["token"]);

    const after = open();
    expect(after.get("ci", "serverUrl")).toBe("https://b.example.com/");
    expect(after.get("ci", "token")).toBeUndefined();
    expect(after.get("ci", "extra")).toBe("x");
  });

  it("writes nothing when the decision throws, and nothing to another account", () => {
    const store = open();
    store.set("ci", "token", "keep");
    store.set("ci", "token", "other", "work");
    expect(() =>
      store.update("ci", undefined, () => {
        throw new Error("refused");
      }),
    ).toThrow("refused");
    store.update("ci", undefined, () => ({ set: {}, forget: ["token"] }));
    expect(open().get("ci", "token")).toBeUndefined();
    expect(open().get("ci", "token", "work")).toBe("other");
  });

  it("works on a named account's own slot", () => {
    const store = open();
    store.update("ci", "work", () => ({ set: { token: "t" }, forget: [] }));
    expect(open().get("ci", "token", "work")).toBe("t");
    expect(open().get("ci", "token")).toBeUndefined();
  });
});
