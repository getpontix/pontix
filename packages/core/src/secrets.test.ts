import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCredentials } from "./credentials.js";
import { SecretStore, resolveSecretKey } from "./secrets.js";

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
      expect(() => SecretStore.open(path, key), String(key)).toThrow(/CONDUIT_SECRET_KEY/);
    }
  });

  it("will not open with a key short enough to guess", () => {
    expect(() => SecretStore.open(path, "hunter2")).toThrow(/at least 16 characters/);
  });

  it("will not open a file that is not one of ours", () => {
    writeFileSync(path, JSON.stringify({ some: "other file" }));

    expect(() => open()).toThrow(/not a conduit credential store/);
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
      { name: "email", env: "CONDUIT_FAKE_EMAIL", description: "", secret: false, required: true },
      { name: "password", env: "CONDUIT_FAKE_PASSWORD", description: "", secret: true, required: true },
    ],
  };

  it("prefers the store over the environment", () => {
    const store = open();
    store.set("fake", "password", "from-the-store");

    const resolved = resolveCredentials(
      spec,
      { CONDUIT_FAKE_EMAIL: "me@example.test", CONDUIT_FAKE_PASSWORD: "from-the-environment" },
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
      CONDUIT_FAKE_EMAIL: "me@example.test",
      CONDUIT_FAKE_PASSWORD: "hunter2",
    });

    expect(resolved["password"]).toBe("hunter2");
  });

  it("still reports what is missing from both", () => {
    const store = open();
    store.set("fake", "email", "me@example.test");

    expect(() => resolveCredentials(spec, {}, "fake", store)).toThrow(
      /Missing required credentials: CONDUIT_FAKE_PASSWORD/,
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
