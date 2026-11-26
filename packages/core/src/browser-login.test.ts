import { describe, expect, it } from "vitest";
import type { BrowserLoginSpec } from "./adapter.js";
import { BrowserLoginDeclarationError, matchesBrowserLoginResponse, validateBrowserLoginSpec } from "./browser-login.js";

const CREDENTIALS = {
  fields: [{ name: "refreshToken", env: "PONTIX_PROBE_REFRESH_TOKEN", description: "t", secret: true, required: true }],
};

const SPEC: BrowserLoginSpec = {
  startUrl: "https://shop.example.test/",
  capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
};

describe("validateBrowserLoginSpec", () => {
  it("accepts a well-formed declaration", () => {
    expect(() => validateBrowserLoginSpec(SPEC, CREDENTIALS)).not.toThrow();
  });

  it.each([
    ["a start URL that is not a URL", { ...SPEC, startUrl: "not a url" }],
    ["an http start URL", { ...SPEC, startUrl: "http://shop.example.test/" }],
    ["a custom-scheme start URL", { ...SPEC, startUrl: "com.example.app://start" }],
    ["a start URL with credentials", { ...SPEC, startUrl: "https://me:pw@shop.example.test/" }],
    ["a lowercase method", { ...SPEC, capture: { ...SPEC.capture, method: "post" } }],
    ["a path without a leading slash", { ...SPEC, capture: { ...SPEC.capture, path: "api/auth/tokens/" } }],
    ["a protocol-relative path", { ...SPEC, capture: { ...SPEC.capture, path: "//evil.test/x" } }],
    ["a path with a query", { ...SPEC, capture: { ...SPEC.capture, path: "/api/auth/tokens/?a=b" } }],
    ["an empty field", { ...SPEC, capture: { ...SPEC.capture, field: "" } }],
    ["a target that is not declared", { ...SPEC, capture: { ...SPEC.capture, into: "session" } }],
  ])("refuses %s", (_label, spec) => {
    expect(() => validateBrowserLoginSpec(spec, CREDENTIALS)).toThrow(BrowserLoginDeclarationError);
  });
});

describe("matchesBrowserLoginResponse", () => {
  const hit = { method: "POST", url: "https://shop.example.test/api/auth/tokens/", status: 200 };

  it("matches the declared method, origin, path and a 2xx status", () => {
    expect(matchesBrowserLoginResponse(SPEC, hit)).toBe(true);
    expect(matchesBrowserLoginResponse(SPEC, { ...hit, status: 201 })).toBe(true);
    expect(matchesBrowserLoginResponse(SPEC, { ...hit, method: "post" })).toBe(true);
  });

  it("ignores a query string on the right path", () => {
    expect(matchesBrowserLoginResponse(SPEC, { ...hit, url: `${hit.url}?x=1` })).toBe(true);
  });

  it.each([
    ["another method", { ...hit, method: "GET" }],
    ["a failed status", { ...hit, status: 400 }],
    ["a redirect status", { ...hit, status: 302 }],
    ["another path", { ...hit, url: "https://shop.example.test/api/auth/tokens/other/" }],
    ["a path that merely starts the same", { ...hit, url: "https://shop.example.test/api/auth/tokens" }],
    ["another origin", { ...hit, url: "https://evil.test/api/auth/tokens/" }],
    ["a look-alike host", { ...hit, url: "https://shop.example.test.evil.test/api/auth/tokens/" }],
    ["another scheme", { ...hit, url: "http://shop.example.test/api/auth/tokens/" }],
    ["a URL that cannot be parsed", { ...hit, url: "::" }],
  ])("ignores %s", (_label, response) => {
    expect(matchesBrowserLoginResponse(SPEC, response)).toBe(false);
  });
});
