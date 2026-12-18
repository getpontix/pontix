import { describe, expect, it } from "vitest";
import type { CredentialField, CredentialSpec } from "./credentials.js";
import {
  ServerUrlDeclarationError,
  ServerUrlError,
  normalizeServerUrl,
  planCredentialWrite,
  serverPath,
  serverUrlFor,
  validateServerUrlField,
} from "./server-url.js";

const field = (extra: Partial<CredentialField> & { name: string }): CredentialField => ({
  env: `PONTIX_X_${extra.name.toUpperCase()}`,
  description: "d",
  secret: false,
  required: true,
  ...extra,
});

const SPEC: CredentialSpec = {
  fields: [
    field({ name: "serverUrl", kind: "serverUrl" }),
    field({ name: "token", secret: true, setBy: "login" }),
    field({ name: "extraSecret", secret: true, required: false }),
    field({ name: "label", required: false }),
  ],
};

function codeOf(raw: string): string | undefined {
  try {
    normalizeServerUrl(raw);
    return undefined;
  } catch (error) {
    return error instanceof ServerUrlError ? error.code : "other";
  }
}

describe("normalizeServerUrl", () => {
  it.each([
    ["https://ci.example.com", "https://ci.example.com/"],
    ["  https://ci.example.com/  ", "https://ci.example.com/"],
    ["HTTPS://CI.Example.COM", "https://ci.example.com/"],
    ["https://ci.example.com:443/", "https://ci.example.com/"],
    ["https://ci.example.com:8443", "https://ci.example.com:8443/"],
    ["https://ci.example.com/woodpecker", "https://ci.example.com/woodpecker/"],
    ["https://ci.example.com/a/b/", "https://ci.example.com/a/b/"],
    // A homelab is the point: private hosts and addresses are fine.
    ["https://192.168.1.20:8000", "https://192.168.1.20:8000/"],
    ["https://localhost", "https://localhost/"],
    ["https://[::1]:9000/ci", "https://[::1]:9000/ci/"],
    ["https://nas.local", "https://nas.local/"],
  ])("accepts %s as %s", (raw, expected) => {
    expect(normalizeServerUrl(raw)).toBe(expected);
  });

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["ci.example.com", "not_url"],
    ["not a url", "not_url"],
    ["http://ci.example.com", "not_https"],
    ["ftp://ci.example.com", "not_https"],
    ["https://user@ci.example.com", "userinfo"],
    ["https://user:pw@ci.example.com", "userinfo"],
    ["https://@ci.example.com", "userinfo"],
    ["https://ci.example.com?a=1", "query"],
    ["https://ci.example.com/?", "query"],
    ["https://ci.example.com/#", "fragment"],
    ["https://ci.example.com/#top", "fragment"],
    ["https://ci.example.com/a/../b", "bad_path"],
    ["https://ci.example.com/a/./b", "bad_path"],
    ["https://ci.example.com/..", "bad_path"],
    ["https://ci.example.com/a/%2e%2e/b", "bad_path"],
    ["https://ci.example.com/a/%2E/b", "bad_path"],
    ["https://ci.example.com/a%2fb", "bad_path"],
    ["https://ci.example.com/a%5Cb", "bad_path"],
    ["https://ci.example.com/a\\b", "bad_path"],
    ["https://ci.example.com//a", "bad_path"],
    ["https://ci.example.com/a//b", "bad_path"],
    ["https://ci.example.com/a b", "bad_path"],
    ["https://ci.example.com/a%00b", "bad_path"],
    [`https://ci.example.com/${"a".repeat(2100)}`, "too_long"],
    // Spellings `new URL` accepts and rewrites: judged on the text as written.
    ["https:/ci.example.com/a/../b", "not_url"],
    ["https:ci.example.com/a/../b", "not_url"],
    ["https:\\\\ci.example.com", "bad_path"],
    ["https://ci.example.com\\..\\x", "bad_path"],
    ["https://ci.example.com/a\n/../b", "bad_path"],
    ["https://ci.example.com/a\tb", "bad_path"],
    ["https://ci.example.com/a\u0000b", "bad_path"],
    ["//ci.example.com", "not_url"],
  ])("refuses %j (%s)", (raw, code) => {
    expect(codeOf(raw)).toBe(code);
  });

  it("never puts the address in an error, so a value with a secret in it cannot leak through one", () => {
    expect(() => normalizeServerUrl("https://user:hunter2@ci.example.com")).toThrow(/must not contain a user name/);
    try {
      normalizeServerUrl("https://user:hunter2@ci.example.com");
    } catch (error) {
      expect(String(error)).not.toContain("hunter2");
    }
  });

  it("is stable: normalising a normalised address changes nothing", () => {
    const once = normalizeServerUrl("https://CI.example.com:443/sub");
    expect(normalizeServerUrl(once)).toBe(once);
  });
});

describe("serverPath and serverUrlFor", () => {
  it("appends to the server's own path, not to its origin", () => {
    expect(serverPath("https://ci.example.com/", "/api/user/token")).toBe("/api/user/token");
    expect(serverPath("https://ci.example.com/woodpecker", "/api/user/token")).toBe("/woodpecker/api/user/token");
    expect(serverUrlFor("https://ci.example.com:8443/woodpecker", "/user/cli-and-api")).toBe(
      "https://ci.example.com:8443/woodpecker/user/cli-and-api",
    );
  });

  it.each(["api", "//evil.test/x", "/a?b=1", "/a#b", "/../x", "/a/%2e%2e/b", "/a%2fb", "/a\\b"])("refuses the path %j", (path) => {
    expect(() => serverPath("https://ci.example.com/", path)).toThrow(ServerUrlError);
  });
});

describe("validateServerUrlField", () => {
  const url = (extra: Partial<CredentialField> = {}) => field({ name: "serverUrl", kind: "serverUrl", ...extra });

  it("accepts none, and one required plain field", () => {
    expect(() => validateServerUrlField({ fields: [field({ name: "token" })] })).not.toThrow();
    expect(() => validateServerUrlField({ fields: [url()] })).not.toThrow();
  });

  it.each([
    ["two of them", { fields: [url(), url({ name: "other" })] }],
    ["a secret one", { fields: [url({ secret: true })] }],
    ["an optional one", { fields: [url({ required: false })] }],
    ["one the login sets", { fields: [url({ setBy: "login" })] }],
    ["a test-only one", { fields: [url({ testOnly: true })] }],
  ])("refuses %s", (_label, spec) => {
    expect(() => validateServerUrlField(spec as CredentialSpec)).toThrow(ServerUrlDeclarationError);
  });
});

describe("planCredentialWrite", () => {
  const stored = (values: Record<string, string>) => (name: string) => values[name];

  it("normalises the address it stores", () => {
    expect(planCredentialWrite(SPEC, { serverUrl: "https://CI.example.com" }, stored({})).set).toEqual({
      serverUrl: "https://ci.example.com/",
    });
  });

  it("refuses a bad address and plans nothing", () => {
    expect(() => planCredentialWrite(SPEC, { serverUrl: "http://ci.example.com", label: "x" }, stored({}))).toThrow(ServerUrlError);
  });

  it("drops every secret and login value when the address changes", () => {
    const plan = planCredentialWrite(
      SPEC,
      { serverUrl: "https://other.example.com" },
      stored({ serverUrl: "https://ci.example.com/", token: "old", extraSecret: "old2", label: "mine" }),
    );
    expect(plan.set).toEqual({ serverUrl: "https://other.example.com/" });
    expect([...plan.forget].sort()).toEqual(["extraSecret", "token"]);
  });

  it("keeps a secret that arrives with the new address: it was entered for it", () => {
    const plan = planCredentialWrite(
      SPEC,
      { serverUrl: "https://other.example.com", extraSecret: "new" },
      stored({ serverUrl: "https://ci.example.com/", token: "old", extraSecret: "old2" }),
    );
    expect(plan.set).toEqual({ serverUrl: "https://other.example.com/", extraSecret: "new" });
    expect(plan.forget).toEqual(["token"]);
  });

  it("keeps everything when the address is the same, however it was typed", () => {
    const plan = planCredentialWrite(
      SPEC,
      { serverUrl: "https://CI.example.com" },
      stored({ serverUrl: "https://ci.example.com/", token: "old" }),
    );
    expect(plan.forget).toEqual([]);
  });

  it("treats the first address, a cleared one and an unusable stored one as changes", () => {
    expect(planCredentialWrite(SPEC, { serverUrl: "https://ci.example.com" }, stored({ token: "t" })).forget).toContain("token");
    expect(planCredentialWrite(SPEC, { serverUrl: "" }, stored({ serverUrl: "https://ci.example.com/", token: "t" }))).toEqual({
      set: {},
      forget: expect.arrayContaining(["serverUrl", "token"]),
    });
    expect(
      planCredentialWrite(SPEC, { serverUrl: "https://ci.example.com" }, stored({ serverUrl: "http://old.example.com", token: "t" })).forget,
    ).toContain("token");
  });

  it("does nothing special for a write that leaves the address alone", () => {
    expect(planCredentialWrite(SPEC, { extraSecret: "x", label: "" }, stored({ serverUrl: "https://ci.example.com/", token: "t" }))).toEqual({
      set: { extraSecret: "x" },
      forget: ["label"],
    });
  });

  it("is a plain write for a connector with no server URL", () => {
    const plain: CredentialSpec = { fields: [field({ name: "a", secret: true }), field({ name: "b" })] };
    expect(planCredentialWrite(plain, { a: "1", b: "" }, stored({ a: "0" }))).toEqual({ set: { a: "1" }, forget: ["b"] });
  });
});
