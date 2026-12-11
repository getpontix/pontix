import { describe, expect, it } from "vitest";
import {
  BrowserOriginsDeclarationError,
  isAllowedBrowserOrigin,
  isSameOriginPath,
  validateBrowserOrigins,
} from "./browser-origins.js";

describe("validateBrowserOrigins", () => {
  it("accepts https origins, with or without a trailing slash", () => {
    expect(() => validateBrowserOrigins(["https://www.shop.test", "https://api.shop.test:8443/"])).not.toThrow();
  });

  it.each([
    ["an empty list", []],
    ["something that is not a URL", ["shop.test"]],
    ["an http origin", ["http://shop.test"]],
    ["credentials", ["https://me:pw@shop.test"]],
    ["a path", ["https://shop.test/home"]],
    ["a query", ["https://shop.test/?a=b"]],
    ["an empty query", ["https://shop.test/?"]],
    ["a fragment", ["https://shop.test/#top"]],
    ["the same origin twice", ["https://shop.test", "https://shop.test/"]],
  ])("refuses %s", (_label, origins) => {
    expect(() => validateBrowserOrigins(origins)).toThrow(BrowserOriginsDeclarationError);
  });
});

describe("isAllowedBrowserOrigin", () => {
  const origins = ["https://www.shop.test"];

  it("allows any path on a declared origin", () => {
    expect(isAllowedBrowserOrigin(origins, "https://www.shop.test/checkout?x=1")).toBe(true);
  });

  it.each([
    ["another host", "https://evil.test/"],
    ["a host that merely starts with it", "https://www.shop.test.evil.test/"],
    ["another subdomain", "https://api.shop.test/"],
    ["another port", "https://www.shop.test:444/"],
    ["http", "http://www.shop.test/"],
    ["credentials", "https://me:pw@www.shop.test/"],
    ["a non-URL", "www.shop.test"],
  ])("refuses %s", (_label, url) => {
    expect(isAllowedBrowserOrigin(origins, url)).toBe(false);
  });
});

describe("isSameOriginPath", () => {
  it.each(["/", "/checkout?a=b", "/a//b"])("accepts %s", (path) => {
    expect(isSameOriginPath(path)).toBe(true);
  });

  it.each(["//evil.test/x", "http://evil.test/", "checkout", "", "/\\evil.test", "/a\nb"])("refuses %j", (path) => {
    expect(isSameOriginPath(path)).toBe(false);
  });
});
