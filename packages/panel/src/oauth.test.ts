import { describe, expect, it } from "vitest";
import { CALLBACK_PATH, readPublicUrl, redirectUriFor } from "./oauth.js";

describe("the redirect URI", () => {
  it("points at the loopback address and the port that was really bound", () => {
    expect(redirectUriFor({ host: "127.0.0.1", port: 7801 })).toBe(`http://127.0.0.1:7801${CALLBACK_PATH}`);
  });

  it("uses the loopback address for a wildcard bind, which a provider would refuse", () => {
    expect(redirectUriFor({ host: "0.0.0.0", port: 7801 })).toBe(`http://127.0.0.1:7801${CALLBACK_PATH}`);
    expect(redirectUriFor({ host: "::", port: 7801 })).toBe(`http://127.0.0.1:7801${CALLBACK_PATH}`);
  });

  it("brackets an IPv6 loopback host", () => {
    expect(redirectUriFor({ host: "::1", port: 7801 })).toBe(`http://[::1]:7801${CALLBACK_PATH}`);
  });
});

describe("the public URL", () => {
  const bound = { host: "0.0.0.0", port: 7801 };

  it("changes nothing while unset", () => {
    expect(readPublicUrl(undefined)).toBeUndefined();
    expect(readPublicUrl("  ")).toBeUndefined();
    expect(redirectUriFor(bound, undefined)).toBe(`http://127.0.0.1:7801${CALLBACK_PATH}`);
  });

  it("becomes the origin of the redirect URI", () => {
    const url = readPublicUrl("https://pontix.example.com");
    expect(redirectUriFor(bound, url)).toBe("https://pontix.example.com/oauth/callback");
  });

  it("drops a trailing slash and keeps a port", () => {
    expect(readPublicUrl("https://pontix.example.com/")).toBe("https://pontix.example.com");
    expect(readPublicUrl("https://pontix.example.com:8443/")).toBe("https://pontix.example.com:8443");
  });

  it("allows http only for a loopback host", () => {
    expect(readPublicUrl("http://localhost:7801")).toBe("http://localhost:7801");
    expect(readPublicUrl("http://127.0.0.1:7801")).toBe("http://127.0.0.1:7801");
    expect(readPublicUrl("http://[::1]:7801")).toBe("http://[::1]:7801");
    expect(() => readPublicUrl("http://pontix.example.com")).toThrow(/https/);
  });

  it.each([
    ["not a url", /absolute URL/],
    ["pontix.example.com", /absolute URL/],
    ["ftp://pontix.example.com", /https/],
    ["https://user:pw@pontix.example.com", /credentials/],
    ["https://pontix.example.com?x=1", /query/],
    ["https://pontix.example.com/?", /query/],
    ["https://pontix.example.com#frag", /fragment/],
    ["https://pontix.example.com/pontix", /no path/],
  ])("refuses %s", (value, message) => {
    expect(() => readPublicUrl(value)).toThrow(message);
  });
});
