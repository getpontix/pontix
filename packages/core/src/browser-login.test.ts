import { describe, expect, it } from "vitest";
import type { BrowserLoginSpec } from "./adapter.js";
import {
  BrowserLoginDeclarationError,
  matchesBrowserLoginResponse,
  readCapturedValue,
  resolveBrowserLogin,
  validateBrowserLoginSpec,
} from "./browser-login.js";
import { ServerUrlDeclarationError, ServerUrlError } from "./server-url.js";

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

const SERVER_CREDENTIALS = {
  fields: [
    { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", description: "u", secret: false, required: true, kind: "serverUrl" as const },
    { name: "token", env: "PONTIX_CI_TOKEN", description: "t", secret: true, required: true, setBy: "login" as const },
  ],
};

const SELF_HOSTED: BrowserLoginSpec = {
  startUrl: { from: "serverUrl", path: "/user/cli-and-api" },
  capture: { method: "POST", path: "/api/user/token", body: "text", into: "token" },
};

describe("a sign-in against the person's own server", () => {
  it("accepts the relative form when a server URL field is declared", () => {
    expect(() => validateBrowserLoginSpec(SELF_HOSTED, SERVER_CREDENTIALS)).not.toThrow();
  });

  it("is a declaration error without a server URL field", () => {
    expect(() => validateBrowserLoginSpec(SELF_HOSTED, CREDENTIALS_WITH("token"))).toThrow(/no credential field has `kind: "serverUrl"`/);
  });

  it.each([
    ["another source", { ...SELF_HOSTED, startUrl: { from: "elsewhere", path: "/x" } }],
    ["a start path with a query", { ...SELF_HOSTED, startUrl: { from: "serverUrl", path: "/x?y=1" } }],
    ["a start path with dot segments", { ...SELF_HOSTED, startUrl: { from: "serverUrl", path: "/a/../b" } }],
    ["a capture path with an encoded slash", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, path: "/a%2fb" } }],
    ["a protocol-relative capture path", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, path: "//evil.test/x" } }],
    ["a text capture that also names a field", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, field: "token" } }],
    ["a json capture without a field", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, body: "json" } }],
    ["an unknown body kind", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, body: "xml" } }],
    ["a capture into the server URL itself", { ...SELF_HOSTED, capture: { ...SELF_HOSTED.capture, into: "serverUrl" } }],
  ])("refuses %s", (_label, spec) => {
    expect(() => validateBrowserLoginSpec(spec as unknown as BrowserLoginSpec, SERVER_CREDENTIALS)).toThrow(BrowserLoginDeclarationError);
  });

  it("refuses a badly declared server URL field", () => {
    const secret = { fields: [{ ...SERVER_CREDENTIALS.fields[0]!, secret: true }, SERVER_CREDENTIALS.fields[1]!] };
    expect(() => validateBrowserLoginSpec(SELF_HOSTED, secret)).toThrow(ServerUrlDeclarationError);
  });

  it("resolves both addresses against the server URL, sub-path included", () => {
    const resolved = resolveBrowserLogin(SELF_HOSTED, SERVER_CREDENTIALS, "https://CI.example.com/woodpecker");
    expect(resolved.startUrl).toBe("https://ci.example.com/woodpecker/user/cli-and-api");
    expect(resolved.capture).toMatchObject({ method: "POST", path: "/woodpecker/api/user/token", body: "text" });
    // At the root of the origin there is no prefix.
    expect(resolveBrowserLogin(SELF_HOSTED, SERVER_CREDENTIALS, "https://ci.example.com").capture.path).toBe("/api/user/token");
  });

  it("refuses to resolve against an address core would not accept, or none", () => {
    expect(() => resolveBrowserLogin(SELF_HOSTED, SERVER_CREDENTIALS, "http://ci.example.com")).toThrow(ServerUrlError);
    expect(() => resolveBrowserLogin(SELF_HOSTED, SERVER_CREDENTIALS)).toThrow(BrowserLoginDeclarationError);
  });

  it("leaves a plain start URL exactly as declared, with the body defaulting to json", () => {
    const resolved = resolveBrowserLogin(SPEC, CREDENTIALS);
    expect(resolved.startUrl).toBe(SPEC.startUrl);
    expect(resolved.capture).toEqual({ ...SPEC.capture, body: "json" });
  });

  it("captures only the resolved path, on the server's origin and under its sub-path", () => {
    const resolved = resolveBrowserLogin(SELF_HOSTED, SERVER_CREDENTIALS, "https://ci.example.com/woodpecker");
    const hit = { method: "POST", url: "https://ci.example.com/woodpecker/api/user/token", status: 200 };
    expect(matchesBrowserLoginResponse(resolved, hit)).toBe(true);
    for (const response of [
      { ...hit, url: "https://ci.example.com/api/user/token" },
      { ...hit, url: "https://ci.example.com/woodpecker/api/user/other" },
      { ...hit, url: "https://evil.test/woodpecker/api/user/token" },
      { ...hit, url: "https://ci.example.com:8443/woodpecker/api/user/token" },
      { ...hit, status: 404 },
      { ...hit, status: 302 },
      { ...hit, method: "GET" },
    ]) {
      expect(matchesBrowserLoginResponse(resolved, response)).toBe(false);
    }
  });

  it("never matches a declaration that has not been resolved", () => {
    expect(matchesBrowserLoginResponse(SELF_HOSTED, { method: "POST", url: "https://ci.example.com/api/user/token", status: 200 })).toBe(false);
  });
});

function CREDENTIALS_WITH(name: string) {
  return { fields: [{ name, env: "PONTIX_X", description: "t", secret: true, required: true }] };
}

describe("readCapturedValue", () => {
  const text = { capture: { body: "text" as const } };
  const json = { capture: { body: "json" as const, field: "refresh_token" } };
  const plain = "text/plain";

  it("keeps the one field of a JSON body, as before", () => {
    expect(readCapturedValue(json, { body: '{"refresh_token":"abc","other":"x"}', contentType: "application/json" })).toEqual({ ok: true, value: "abc" });
  });

  it.each(["not json", "[]", '{"other":"x"}', '{"refresh_token":""}', '{"refresh_token":5}'])("refuses the JSON body %j", (body) => {
    const result = readCapturedValue(json, { body, contentType: "application/json" });
    expect(result.ok).toBe(false);
  });

  it("does not look at the content type of a JSON body", () => {
    expect(readCapturedValue(json, { body: '{"refresh_token":"abc"}', contentType: undefined }).ok).toBe(true);
  });

  it.each([
    ["abc.def-ghi_123", "abc.def-ghi_123"],
    ["abc\n", "abc"],
    ["abc\r\n", "abc"],
  ])("keeps a text body %j", (body, value) => {
    expect(readCapturedValue(text, { body, contentType: plain })).toEqual({ ok: true, value });
  });

  it.each(["text/plain; charset=utf-8", "TEXT/PLAIN;charset=UTF-8", " text/plain "])("accepts the content type %j", (contentType) => {
    expect(readCapturedValue(text, { body: "abc", contentType }).ok).toBe(true);
  });

  it.each([
    ["no content type", undefined],
    ["HTML", "text/html; charset=utf-8"],
    ["JSON", "application/json"],
    ["a look-alike", "text/plainish"],
    ["a suffix", "application/x-text/plain"],
  ])("refuses a text body served as %s", (_label, contentType) => {
    expect(readCapturedValue(text, { body: "abc", contentType }).ok).toBe(false);
  });

  it.each([
    ["an HTML page", "<!doctype html><html><body>Sign in</body></html>"],
    ["a tag", "<b>x</b>"],
    ["two lines", "abc\ndef"],
    ["two trailing newlines", "abc\n\n"],
    ["a leading space", " abc"],
    ["a trailing space", "abc "],
    ["inner whitespace", "ab cd"],
    ["a tab", "ab\tcd"],
    ["a control character", "ab\u0007cd"],
    ["a null byte", "ab\u0000cd"],
    ["non-ASCII text", "tókén"],
    ["nothing", ""],
    ["only a newline", "\n"],
    ["more than the maximum", "a".repeat(2049)],
  ])("refuses a text body that is %s", (_label, body) => {
    expect(readCapturedValue(text, { body, contentType: plain }).ok).toBe(false);
  });

  it("accepts a value of exactly the maximum", () => {
    expect(readCapturedValue(text, { body: "a".repeat(2048), contentType: plain }).ok).toBe(true);
  });

  it("never puts the body in a refusal", () => {
    for (const body of ["secret-token-value\nsecond line", "secret-token-value <b>", "secret-token-value ".repeat(300)]) {
      const result = readCapturedValue(text, { body, contentType: plain });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("secret-token-value");
    }
    const wrongType = readCapturedValue(text, { body: "secret-token-value", contentType: "text/html" });
    expect(JSON.stringify(wrongType)).not.toContain("secret-token-value");
  });
});
