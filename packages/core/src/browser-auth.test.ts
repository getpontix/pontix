import { describe, expect, it } from "vitest";
import type { BrowserAuthSpec } from "./adapter.js";
import {
  BrowserAuthDeclarationError,
  browserAuthHeaderValue,
  extractBrowserToken,
  parseBrowserTokenExpiry,
  validateBrowserAuth,
} from "./browser-auth.js";

const APP = "https://app.example.test";
const API = "https://api.example.test";
const ORIGINS = [APP, API];
const SPEC: BrowserAuthSpec = {
  origin: APP,
  storage: "localStorage",
  key: "session-store",
  jsonPath: "accessToken",
  expiresPath: "expires_at",
  scheme: "Bearer",
  hosts: [API],
};

describe("validateBrowserAuth", () => {
  it("refuses a connector that also declares credentials or a browserLogin, since the shared window keeps one sign-in", () => {
    expect(() => validateBrowserAuth(SPEC, ORIGINS, { credentials: { fields: [{}] } })).toThrow(/credentials or a browserLogin/);
    expect(() => validateBrowserAuth(SPEC, ORIGINS, { browserLogin: {} })).toThrow(/credentials or a browserLogin/);
    expect(() => validateBrowserAuth(SPEC, ORIGINS, { credentials: { fields: [] } })).not.toThrow();
  });

  it("accepts a full declaration, and the minimal one (raw value, no scheme)", () => {
    expect(() => validateBrowserAuth(SPEC, ORIGINS)).not.toThrow();
    expect(() =>
      validateBrowserAuth({ origin: APP, storage: "sessionStorage", key: "token", hosts: [APP] }, ORIGINS),
    ).not.toThrow();
    expect(() => validateBrowserAuth({ ...SPEC, jsonPath: "auth.tokens.access", expiresPath: "auth.exp" }, ORIGINS)).not.toThrow();
  });

  it.each<[string, Record<string, unknown>, string[] | undefined]>([
    ["no browserOrigins", {}, undefined],
    ["an origin that is not a declared browser origin", { origin: "https://other.example.test" }, ORIGINS],
    ["an origin with a path", { origin: `${APP}/home` }, ORIGINS],
    ["an http origin", { origin: "http://app.example.test" }, ["http://app.example.test", API]],
    ["an IP origin", { origin: "https://10.0.0.5" }, ["https://10.0.0.5", API]],
    ["a localhost origin", { origin: "https://localhost" }, ["https://localhost", API]],
    ["an unknown storage area", { storage: "cookie" as never }, ORIGINS],
    ["a key with a space", { key: "a b" }, ORIGINS],
    ["an empty key", { key: "" }, ORIGINS],
    ["a key that is too long", { key: "k".repeat(129) }, ORIGINS],
    ["a jsonPath that is too deep", { jsonPath: "a.b.c.d.e.f" }, ORIGINS],
    ["a jsonPath with __proto__", { jsonPath: "a.__proto__" }, ORIGINS],
    ["an empty jsonPath segment", { jsonPath: "a..b" }, ORIGINS],
    ["an expiresPath without jsonPath", { jsonPath: undefined }, ORIGINS],
    ["another header", { header: "x-token" as never }, ORIGINS],
    ["a scheme with a space", { scheme: "Bearer x" }, ORIGINS],
    ["no hosts", { hosts: [] }, ORIGINS],
    ["too many hosts", { hosts: ["https://a.example.test", "https://b.example.test", "https://c.example.test", "https://d.example.test", "https://e.example.test"] }, ORIGINS],
    ["an http host", { hosts: ["http://api.example.test"] }, [APP, "http://api.example.test"]],
    ["a host with a path", { hosts: [`${API}/v1`] }, ORIGINS],
    ["a host with credentials", { hosts: ["https://me:pw@api.example.test"] }, ORIGINS],
    ["an IP host", { hosts: ["https://10.0.0.5"] }, [APP, "https://10.0.0.5"]],
    ["localhost", { hosts: ["https://localhost"] }, [APP, "https://localhost"]],
    ["a host that is not a browser origin", { hosts: ["https://elsewhere.example.test"] }, ORIGINS],
    ["a host twice", { hosts: [API, `${API}/`] }, ORIGINS],
    ["an empty signInOrigins", { signInOrigins: [] }, ORIGINS],
    ["an http signInOrigin", { signInOrigins: ["http://auth.example.test"] }, ORIGINS],
    ["a signInOrigin with a path", { signInOrigins: ["https://auth.example.test/oauth"] }, ORIGINS],
    ["an IP signInOrigin", { signInOrigins: ["https://10.0.0.5"] }, ORIGINS],
    ["a localhost signInOrigin", { signInOrigins: ["https://localhost"] }, ORIGINS],
    ["a signInOrigin that is the auth origin", { signInOrigins: [APP] }, ORIGINS],
    ["a signInOrigin twice", { signInOrigins: ["https://auth.example.test", "https://auth.example.test/"] }, ORIGINS],
    ["too many signInOrigins", { signInOrigins: ["https://a.example.test", "https://b.example.test", "https://c.example.test", "https://d.example.test", "https://e.example.test"] }, ORIGINS],
  ])("refuses %s", (_label, change, origins) => {
    expect(() => validateBrowserAuth({ ...SPEC, ...change } as BrowserAuthSpec, origins)).toThrow(BrowserAuthDeclarationError);
  });
});

describe("validateBrowserAuth signInOrigins", () => {
  it("accepts a sign-in host that is not a browser origin", () => {
    expect(() => validateBrowserAuth({ ...SPEC, signInOrigins: ["https://auth.example.test"] }, ORIGINS)).not.toThrow();
  });
});

describe("extractBrowserToken", () => {
  it("reads the whole value when no jsonPath is declared", () => {
    expect(extractBrowserToken("abc.def-ghi\n", { ...SPEC, jsonPath: undefined, expiresPath: undefined } as unknown as BrowserAuthSpec)).toEqual({
      value: "abc.def-ghi",
      expiresAtMs: undefined,
    });
  });

  it("reads a field and a nested field of a JSON value, with the expiry", () => {
    const raw = JSON.stringify({ accessToken: "t0k", expires_at: 1_900_000_000, auth: { access: "nested" } });
    expect(extractBrowserToken(raw, SPEC)).toEqual({ value: "t0k", expiresAtMs: 1_900_000_000_000 });
    expect(extractBrowserToken(raw, { ...SPEC, jsonPath: "auth.access", expiresPath: undefined } as unknown as BrowserAuthSpec)?.value).toBe("nested");
  });

  it.each([
    ["nothing stored", null],
    ["an empty value", ""],
    ["a value that is not JSON", "not json"],
    ["JSON without the field", JSON.stringify({ other: "x" })],
    ["a field that is not a string", JSON.stringify({ accessToken: 5 })],
    ["a token with a space", JSON.stringify({ accessToken: "a b" })],
    ["a token with a line break", JSON.stringify({ accessToken: "a\r\nx-evil: 1" })],
    ["a token that is too long", JSON.stringify({ accessToken: "a".repeat(9000) })],
  ])("gives nothing for %s", (_label, raw) => {
    expect(extractBrowserToken(raw, SPEC)).toBeUndefined();
  });

  it("does not walk into prototype members", () => {
    expect(extractBrowserToken("{}", { ...SPEC, jsonPath: "toString" })).toBeUndefined();
  });
});

describe("parseBrowserTokenExpiry", () => {
  it("reads unix seconds, milliseconds and ISO dates", () => {
    expect(parseBrowserTokenExpiry(1_900_000_000)).toBe(1_900_000_000_000);
    expect(parseBrowserTokenExpiry("1900000000")).toBe(1_900_000_000_000);
    expect(parseBrowserTokenExpiry(1_900_000_000_000)).toBe(1_900_000_000_000);
    expect(parseBrowserTokenExpiry("2030-03-17T17:46:40.000Z")).toBe(1_900_000_000_000);
  });

  it.each([undefined, null, "soon", 0, -5, Number.NaN, {}])("gives nothing for %j", (value) => {
    expect(parseBrowserTokenExpiry(value)).toBeUndefined();
  });
});

describe("browserAuthHeaderValue", () => {
  it("prefixes the scheme, or sends the raw token without one", () => {
    expect(browserAuthHeaderValue(SPEC, "t")).toBe("Bearer t");
    expect(browserAuthHeaderValue({ ...SPEC, scheme: undefined } as unknown as BrowserAuthSpec, "t")).toBe("t");
  });
});
