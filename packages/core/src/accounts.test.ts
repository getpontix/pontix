import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ACCOUNT,
  accountConflicts,
  accountEnvName,
  accountSlot,
  canonicalAccount,
  namedAccounts,
  reservedAccountName,
  assertAccountName,
  defaultAccountsPath,
  discoverAccounts,
  isAccountName,
  parseAccounts,
  primaryAccount,
  readAccounts,
  readAccountsStrict,
  setPrimaryAccount,
  writeAccounts,
} from "./accounts.js";
import type { CredentialSpec } from "./credentials.js";

const SPEC: CredentialSpec = {
  fields: [
    { name: "token", env: "PONTIX_X_TOKEN", description: "", secret: true, required: true },
    { name: "region", env: "PONTIX_X_REGION", description: "", secret: false, required: false },
  ],
};

describe("account names", () => {
  it.each(["personal", "maria", "a", "work2", "a".repeat(24)])("accepts %s", (name) => {
    expect(isAccountName(name)).toBe(true);
  });

  it.each(["", "Work", "2fast", "my-work", "my_work", "a".repeat(25), "a@b", "a b"])("rejects %j", (name) => {
    expect(isAccountName(name)).toBe(false);
    expect(() => assertAccountName(name)).toThrow(/not an account name/);
  });

  it("names the implicit primary account principal", () => {
    expect(DEFAULT_ACCOUNT).toBe("principal");
    expect(isAccountName(DEFAULT_ACCOUNT)).toBe(true);
  });

  it("suffixes a declared environment name in upper case", () => {
    expect(accountEnvName("PONTIX_X_TOKEN", "work")).toBe("PONTIX_X_TOKEN__WORK");
  });

  it("spells the primary account as no account", () => {
    expect(accountSlot(undefined, "personal")).toBeUndefined();
    expect(accountSlot("personal", "personal")).toBeUndefined();
    expect(accountSlot("work", "personal")).toBe("work");
  });
});

describe("the primary account file", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-accounts-"));
    path = join(dir, "accounts.json");
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("sits beside the panel configuration", () => {
    expect(defaultAccountsPath("/home/me")).toBe("/home/me/.config/pontix/accounts.json");
  });

  it("keeps principal for a module that chose nothing, and for a missing file", () => {
    expect(primaryAccount(readAccounts(path), "duin")).toBe("principal");
  });

  it("ignores invalid entries and keeps the valid ones", () => {
    const parsed = parseAccounts(
      JSON.stringify({
        duin: { primary: "personal" },
        bad: { primary: "Not Valid" },
        wrongType: { primary: 3 },
        nothing: null,
        plain: "personal",
      }),
    );
    expect(parsed).toEqual({ duin: { primary: "personal" } });
  });

  it.each(["not json", "[]", "null", "42"])("reads %j as nothing chosen", (text) => {
    expect(parseAccounts(text)).toEqual({});
  });

  it("writes 0600 and reads back what was written", () => {
    setPrimaryAccount(path, "duin", "personal", []);
    setPrimaryAccount(path, "wallapop", "maria", []);

    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readAccounts(path)).toEqual({ duin: { primary: "personal" }, wallapop: { primary: "maria" } });
    expect(primaryAccount(readAccounts(path), "duin")).toBe("personal");
  });

  it("refuses to write a name that is not an account name", () => {
    expect(() => setPrimaryAccount(path, "duin", "My Account", [])).toThrow(/not an account name/);
  });

  it("refuses a name that is already another account of the module", () => {
    expect(() => setPrimaryAccount(path, "duin", "maria", ["maria", "work"])).toThrow(/already another account of duin/);
    expect(readAccounts(path)).toEqual({});
    setPrimaryAccount(path, "duin", "personal", ["maria"]);
    expect(primaryAccount(readAccounts(path), "duin")).toBe("personal");
  });

  it("keeps a hand-edited __proto__ key off the prototype", () => {
    const parsed = parseAccounts('{"__proto__":{"primary":"evil"},"constructor":{"primary":"x"},"duin":{"primary":"a"}}');
    expect(({} as Record<string, unknown>)["primary"]).toBeUndefined();
    expect(Object.getPrototypeOf(parsed)).toBeNull();
    expect(primaryAccount(parsed, "duin")).toBe("a");
    expect(primaryAccount(parsed, "other")).toBe("principal");
    expect(primaryAccount(parsed, "toString")).toBe("principal");
  });

  it.each(["{", "[]", "null"])("refuses to rewrite a file it cannot read as accounts (%j)", (text) => {
    writeFileSync(path, text, "utf8");
    expect(() => setPrimaryAccount(path, "duin", "personal", [])).toThrow(new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("starts from nothing when the file is absent", () => {
    expect(readAccountsStrict(path)).toEqual({});
  });

  it("replaces the file as a whole", () => {
    writeAccounts(path, { duin: { primary: "a" } });
    writeAccounts(path, { duin: { primary: "b" } });
    expect(readAccounts(path)).toEqual({ duin: { primary: "b" } });
  });

  it("reads a file somebody left unreadable as nothing chosen", () => {
    writeFileSync(path, "{", "utf8");
    expect(readAccounts(path)).toEqual({});
  });
});

describe("discoverAccounts", () => {
  const store = { accountsFor: (module: string) => (module === "x" ? ["work", "alt"] : []) };

  it("lists only the primary account when nothing else exists", () => {
    expect(discoverAccounts("x", SPEC, {}, undefined)).toEqual(["principal"]);
    expect(discoverAccounts("y", SPEC, {}, store, "personal")).toEqual(["personal"]);
  });

  it("puts the primary first and sorts the rest, from the store and the environment", () => {
    const env = { PONTIX_X_TOKEN__MARIA: "t", PONTIX_X_REGION__ZED: "eu", PONTIX_X_TOKEN: "primary" };
    expect(discoverAccounts("x", SPEC, env, store, "personal")).toEqual(["personal", "alt", "maria", "work", "zed"]);
  });

  it("does not list a name twice, or the primary again", () => {
    const env = { PONTIX_X_TOKEN__WORK: "t", PONTIX_X_TOKEN__PERSONAL: "t" };
    expect(discoverAccounts("x", SPEC, env, store, "personal")).toEqual(["personal", "alt", "work"]);
  });

  it("ignores suffixes that are not account names, empty values, other connectors and lower case", () => {
    const env = {
      "PONTIX_X_TOKEN__MY_WORK": "t",
      PONTIX_X_TOKEN__2FAST: "t",
      PONTIX_X_TOKEN__EMPTY: "",
      PONTIX_X_TOKEN__lower: "t",
      PONTIX_OTHER_TOKEN__WORK: "t",
      PONTIX_X_TOKEN_: "t",
    };
    expect(discoverAccounts("y", SPEC, env, undefined)).toEqual(["principal"]);
  });
});

describe("accountConflicts", () => {
  const store = { accountsFor: (module: string) => (module === "x" ? ["work", "alt"] : []) };

  it("names a stored or environment account that carries the primary's name", () => {
    expect(accountConflicts("x", SPEC, {}, store, "work")).toEqual(["work"]);
    expect(accountConflicts("x", SPEC, { PONTIX_X_TOKEN__MARIA: "t" }, store, "maria")).toEqual(["maria"]);
  });

  it("is empty when nothing clashes", () => {
    expect(accountConflicts("x", SPEC, {}, store, "personal")).toEqual([]);
    expect(accountConflicts("x", SPEC, {}, undefined)).toEqual([]);
  });
});

describe("the old name of the primary account", () => {
  it("means the primary account when no account has that name", () => {
    expect(canonicalAccount("default", "principal", ["work"])).toBe("principal");
    expect(canonicalAccount("default", "personal", [])).toBe("personal");
    expect(accountSlot("default", "principal", ["work"])).toBeUndefined();
    expect(accountSlot("default", "personal")).toBeUndefined();
  });

  it("loses to an account that really has that name", () => {
    expect(canonicalAccount("default", "principal", ["default"])).toBe("default");
    expect(accountSlot("default", "principal", ["default", "work"])).toBe("default");
  });

  it("leaves every other name alone", () => {
    expect(canonicalAccount("work", "principal", ["work"])).toBe("work");
    expect(accountSlot("work", "principal", ["work"])).toBe("work");
    expect(accountSlot("principal", "principal", ["work"])).toBeUndefined();
    expect(accountSlot(undefined, "principal")).toBeUndefined();
  });

  it("cannot be given to a new account or to the primary", () => {
    expect(reservedAccountName("default")).toMatch(/another name for the primary account/);
    expect(reservedAccountName("work")).toBeUndefined();
    expect(() => setPrimaryAccount("/nonexistent/accounts.json", "duin", "default", [])).toThrow(/another name for the primary/);
  });
});

describe("a named account called principal", () => {
  it("keeps an unnamed primary labelled default, so no name appears twice", () => {
    expect(primaryAccount({}, "x", ["principal", "work"])).toBe("default");
    expect(primaryAccount({}, "x", ["work"])).toBe("principal");
  });

  it("does not touch a primary somebody named", () => {
    expect(primaryAccount({ x: { primary: "personal" } }, "x", ["principal"])).toBe("personal");
  });

  it("lists the primary once under the legacy label", () => {
    const store = { accountsFor: () => ["principal"] };
    const taken = namedAccounts("x", SPEC, {}, store);
    expect(taken).toEqual(["principal"]);
    expect(discoverAccounts("x", SPEC, {}, store, primaryAccount({}, "x", taken))).toEqual(["default", "principal"]);
  });

  it("finds one that lives in the environment too", () => {
    expect(namedAccounts("x", SPEC, { PONTIX_X_TOKEN__PRINCIPAL: "t" }, undefined)).toEqual(["principal"]);
  });
});
