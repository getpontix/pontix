import { describe, expect, it } from "vitest";
import adapter from "./index.js";

describe("the Wallapop manifest", () => {
  it("is a private API, in Spain, verified against a real capture", () => {
    expect(adapter.id).toBe("wallapop");
    expect(adapter.sourceKind).toBe("private_api");
    expect(adapter.country).toBe("ES");
    expect(adapter.verifiedAt).toBe("2026-11-18");
  });

  it("asks for one credential, the refresh token, and no client id or secret", () => {
    expect(
      adapter.credentials.fields.map(({ name, env, secret, required }) => ({ name, env, secret, required })),
    ).toEqual([
      { name: "refreshToken", env: "PONTIX_WALLAPOP_REFRESH_TOKEN", secret: true, required: true },
    ]);
  });

  it("declares the app's public client and its custom-scheme redirect", () => {
    expect(adapter.oauth).toMatchObject({
      authorizationUrl:
        "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/auth",
      tokenUrl: "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/token",
      scopes: ["openid", "offline_access"],
      clientId: "ios",
      refreshTokenField: "refreshToken",
      redirectUri: "com.wallapop://callback",
      extraAuthorizationParams: { ui_locales: "es-ES" },
    });
  });

  it("carries a synthetic, well-formed authContext the realm's validator accepts", () => {
    const authContext = adapter.oauth?.extraAuthorizationParams?.["authContext"];
    expect(typeof authContext).toBe("string");
    const decoded = JSON.parse(Buffer.from(authContext as string, "base64").toString("utf8"));
    expect(Object.keys(decoded).sort()).toEqual(
      ["appVersion", "deviceID", "deviceOS", "justRegistered", "semanticVersion", "sessionID", "trackingUserID"].sort(),
    );
  });

  it("names a refresh-token field it actually declares", () => {
    const declared = adapter.credentials.fields.map((field) => field.name);
    expect(declared).toContain(adapter.oauth?.refreshTokenField);
  });
});

describe("the favourites tools", () => {
  const byName = (name: string) => adapter.tools.find((tool) => tool.name === name);

  it("registers the list as a read and the add and remove as writes", () => {
    expect(byName("list_favorites")?.readOnly).toBe(true);
    expect(byName("add_favorite")?.readOnly).toBe(false);
    expect(byName("remove_favorite")?.readOnly).toBe(false);
  });

  it("leaves the other tools read-only", () => {
    const writes = adapter.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name).sort();
    expect(writes).toEqual(["add_favorite", "remove_favorite"]);
  });
});
