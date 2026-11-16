import { afterEach, describe, expect, it } from "vitest";
import { buildAuthContext } from "./auth-context.js";

function decode(blob: string): Record<string, string> {
  return JSON.parse(Buffer.from(blob, "base64").toString("utf8"));
}

const KEYS = [
  "appVersion",
  "deviceID",
  "deviceOS",
  "justRegistered",
  "semanticVersion",
  "sessionID",
  "trackingUserID",
];

describe("the Wallapop authContext builder", () => {
  afterEach(() => {
    delete process.env["PONTIX_WALLAPOP_APP_VERSION"];
    delete process.env["PONTIX_WALLAPOP_SEMANTIC_VERSION"];
  });

  it("builds base64 that decodes to the keys and constants the app sends", () => {
    const decoded = decode(buildAuthContext());
    expect(Object.keys(decoded).sort()).toEqual(KEYS);
    expect(decoded["appVersion"]).toBe("989");
    expect(decoded["semanticVersion"]).toBe("1.338.0");
    expect(decoded["deviceOS"]).toBe("2");
    expect(decoded["justRegistered"]).toBe("false");
  });

  it("generates a fresh device, session and tracking id on every build", () => {
    const a = decode(buildAuthContext());
    const b = decode(buildAuthContext());
    expect(a["deviceID"]).not.toBe(b["deviceID"]);
    expect(a["sessionID"]).not.toBe(b["sessionID"]);
    expect(a["trackingUserID"]).not.toBe(b["trackingUserID"]);
  });

  it("shapes the device as an uppercase UUID and the session as the app does", () => {
    const decoded = decode(buildAuthContext());
    expect(decoded["deviceID"]).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    expect(decoded["sessionID"]).toMatch(
      /^[a-z]{4}-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}-i-w$/,
    );
    expect(decoded["trackingUserID"]).toMatch(/^-\d+$/);
  });

  it("lets the environment raise the app version floor", () => {
    process.env["PONTIX_WALLAPOP_APP_VERSION"] = "1000";
    process.env["PONTIX_WALLAPOP_SEMANTIC_VERSION"] = "1.400.0";
    const decoded = decode(buildAuthContext());
    expect(decoded["appVersion"]).toBe("1000");
    expect(decoded["semanticVersion"]).toBe("1.400.0");
  });
});
