import { describe, expect, it } from "vitest";
import { CALLBACK_PATH, redirectUriFor } from "./oauth.js";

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
