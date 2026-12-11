import { describe, expect, it } from "vitest";
import {
  BrowserOriginsDeclarationError,
  isAllowedBrowserOrigin,
  HumanCheckDeclarationError,
  isSameOriginPath,
  readHumanCheck,
  resolveBrowserFetchTarget,
  validateBrowserOrigins,
  validateHumanCheck,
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

const NONE = { credentials: { fields: [] } };

describe("validateHumanCheck", () => {
  const origins = ["https://www.shop.test", "https://api.shop.test"];

  it("accepts an https url on a declared origin and a cookie name", () => {
    expect(() => validateHumanCheck({ url: "https://www.shop.test/challenge", cookie: "cf_clearance" }, origins, NONE)).not.toThrow();
  });

  it.each([
    ["an http url", { url: "http://www.shop.test/challenge", cookie: "cf_clearance" }],
    ["a url that is not a URL", { url: "www.shop.test", cookie: "cf_clearance" }],
    ["credentials", { url: "https://me:pw@www.shop.test/", cookie: "cf_clearance" }],
    ["an origin that was not declared", { url: "https://other.test/challenge", cookie: "cf_clearance" }],
    ["a lookalike origin", { url: "https://www.shop.test.evil.test/", cookie: "cf_clearance" }],
    ["an empty cookie", { url: "https://www.shop.test/", cookie: "" }],
    ["a cookie name with a separator", { url: "https://www.shop.test/", cookie: "a=b; c" }],
  ])("refuses %s", (_label, spec) => {
    expect(() => validateHumanCheck(spec, origins, NONE)).toThrow(HumanCheckDeclarationError);
  });

  it("refuses a humanCheck without browserOrigins", () => {
    expect(() => validateHumanCheck({ url: "https://www.shop.test/", cookie: "cf_clearance" }, undefined, NONE)).toThrow(
      HumanCheckDeclarationError,
    );
  });
});

describe("validateHumanCheck with the connector's other declarations", () => {
  const origins = ["https://www.shop.test"];
  const spec = { url: "https://www.shop.test/", cookie: "cf_clearance" };

  it("accepts a connector with no credential fields and no browserLogin", () => {
    expect(() => validateHumanCheck(spec, origins, { credentials: { fields: [] } })).not.toThrow();
  });

  it("refuses a connector that also declares credentials", () => {
    const credentials = { fields: [{ name: "token", label: "Token", secret: true }] } as never;
    expect(() => validateHumanCheck(spec, origins, { credentials })).toThrow(/credentials or a browserLogin/);
  });

  it("refuses a connector that also declares a browserLogin", () => {
    expect(() => validateHumanCheck(spec, origins, { credentials: { fields: [] }, browserLogin: {} })).toThrow(
      HumanCheckDeclarationError,
    );
  });
});

describe("readHumanCheck", () => {
  const origins = ["https://www.shop.test"];

  it("returns a valid declaration", () => {
    const spec = { url: "https://www.shop.test/c", cookie: "cf_clearance" };
    expect(readHumanCheck(spec, origins, NONE)).toEqual(spec);
  });

  it.each([undefined, null, "x", { url: 1, cookie: "a" }, { url: "http://www.shop.test/", cookie: "a" }, { url: "https://www.shop.test/", cookie: "" }])(
    "drops %j",
    (value) => {
      expect(readHumanCheck(value, origins, NONE)).toBeUndefined();
    },
  );

  it("drops a declaration of a connector that also has credentials or a browserLogin", () => {
    const spec = { url: "https://www.shop.test/c", cookie: "cf_clearance" };
    expect(readHumanCheck(spec, origins, { credentials: { fields: [{ name: "t" }] } })).toBeUndefined();
    expect(readHumanCheck(spec, origins, { credentials: { fields: [] }, browserLogin: true })).toBeUndefined();
  });

  it("drops a declaration when there are no browserOrigins", () => {
    expect(readHumanCheck({ url: "https://www.shop.test/", cookie: "a" }, undefined, NONE)).toBeUndefined();
  });
});

describe("resolveBrowserFetchTarget", () => {
  const origins = ["https://www.shop.test", "https://api.shop.test"];

  it("resolves a same-origin path", () => {
    expect(resolveBrowserFetchTarget(origins, "/api/x?y=1")).toBe("path");
  });

  it("resolves an absolute https url on a declared origin", () => {
    expect(resolveBrowserFetchTarget(origins, "https://api.shop.test/b2c/search")).toBe("absolute");
  });

  it.each([
    "https://evil.test/x",
    "http://api.shop.test/x",
    "//api.shop.test/x",
    "https://me:pw@api.shop.test/x",
    "https://api.shop.test.evil.test/x",
    "https://api.shop.test/x\n",
    "relative/path",
    "",
  ])("refuses %j", (target) => {
    expect(resolveBrowserFetchTarget(origins, target)).toBeUndefined();
  });
});
