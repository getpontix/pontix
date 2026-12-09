import { HttpClient, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthFlow, readExpiry } from "./auth.js";

/**
 * This is the first connector to use the proactive half of the authentication
 * lifecycle, so the pieces core relies on are pinned here: a published expiry,
 * a renewal that may or may not rotate the refresh token, and a user id that
 * only the login ever returns.
 */

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ email: "me@example.test", password: "hunter2" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function client(): HttpClient {
  return new HttpClient({
    baseUrl: "https://api.app.playtomic.io",
    adapterId: "playtomic",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

function stub(body: unknown, init: ResponseInit = { status: 200 }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Relative, so the suite does not rot the moment a hardcoded date goes past. */
const IN_AN_HOUR = Date.now() + 3_600_000;

const LOGIN = {
  access_token: "access-1",
  refresh_token: "refresh-1",
  access_expiration: new Date(IN_AN_HOUR).toISOString(),
  user: { id: "player-42" },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readExpiry", () => {
  const seconds = Math.floor(IN_AN_HOUR / 1_000);

  it.each([
    ["an ISO timestamp", new Date(IN_AN_HOUR).toISOString(), IN_AN_HOUR],
    ["epoch milliseconds", IN_AN_HOUR, IN_AN_HOUR],
    ["epoch seconds", seconds, seconds * 1_000],
    ["epoch seconds as a string", String(seconds), seconds * 1_000],
  ])("reads %s", (_label, raw, expected) => {
    expect(readExpiry(raw)).toBe(expected);
  });

  it.each([
    ["nonsense", "next tuesday"],
    ["an empty string", ""],
    ["nothing at all", undefined],
    ["a boolean", true],
  ])("returns undefined for %s rather than inventing a renewal time", (_label, raw) => {
    // No expiry means core recovers from a rejected request instead: worse,
    // but correct. A guessed timestamp would schedule renewals wrong.
    expect(readExpiry(raw)).toBeUndefined();
  });

  it.each([
    ["zero", 0],
    ["a negative epoch", -1_000],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["an ISO timestamp already past", new Date(Date.now() - 60_000).toISOString()],
    ["a past epoch in seconds", 1_000_000_000],
  ])("refuses %s, which is parseable but would renew on every call", (_label, raw) => {
    // A past expiry keeps core's usability check false forever, so every call
    // renews — twice for a tool that resolves the session and then requests.
    // Degrading to reactive recovery is the polite answer.
    expect(readExpiry(raw)).toBeUndefined();
  });
});

describe("Playtomic auth flow", () => {
  it("posts the declared credentials and the customer role to the login endpoint", async () => {
    const fetchMock = stub(LOGIN);

    await createAuthFlow(client()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("https://api.app.playtomic.io/v3/auth/login");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "me@example.test",
      password: "hunter2",
      requested_user_roles: ["ROLE_CUSTOMER"],
    });
  });

  it("carries the access token, the refresh token, the user id and the expiry", async () => {
    stub(LOGIN);

    const result = await createAuthFlow(client()).login(context());

    expect(result.token).toEqual({
      access: "access-1",
      refresh: "refresh-1",
      userId: "player-42",
    });
    // The expiry is what makes this the proactive case rather than the reactive one.
    expect(result.expiresAt).toBe(IN_AN_HOUR);
  });

  it("omits the expiry when the login publishes none, so core recovers reactively", async () => {
    stub({ access_token: "a", refresh_token: "r", user: { id: "u" } });

    const result = await createAuthFlow(client()).login(context());

    expect(result.expiresAt).toBeUndefined();
  });

  it.each([
    ["a nested user object", { access_token: "a", refresh_token: "r", user: { id: "u" } }],
    ["a flat user_id", { access_token: "a", refresh_token: "r", user_id: "u" }],
    ["camelCase throughout", { accessToken: "a", refreshToken: "r", userId: "u" }],
  ])("reads %s", async (_label, body) => {
    stub(body);

    const result = await createAuthFlow(client()).login(context());

    expect(result.token).toEqual({ access: "a", refresh: "r", userId: "u" });
  });

  it.each([
    // One field missing at a time, the rest present, so each rejection can only
    // come from the field under test.
    ["no access token", { refresh_token: "r", user: { id: "u" } }],
    ["no refresh token", { access_token: "a", user: { id: "u" } }],
    ["no user id", { access_token: "a", refresh_token: "r" }],
  ])("reports a login with %s as a shape change", async (_label, body) => {
    stub(body);

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "playtomic",
    });
  });

  it("treats a login without a usable token as a shape change, not a credential problem", async () => {
    stub({ detail: "ok" });

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "playtomic",
    });
  });

  it("never puts the password in the error when the shape is wrong", async () => {
    stub({ detail: "ok" });

    let message = "";
    try {
      await createAuthFlow(client()).login(context());
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toContain("hunter2");
    expect(message).toContain("Keys received");
  });
});

describe("Playtomic renewal", () => {
  const current = { access: "access-1", refresh: "refresh-1", userId: "player-42" };

  it("spends the refresh token against the renewal endpoint", async () => {
    const fetchMock = stub({ access_token: "access-2" });

    await createAuthFlow(client()).renew?.(current, context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("https://api.app.playtomic.io/v3/auth/token");
    expect(JSON.parse(String(init.body))).toEqual({ refresh_token: "refresh-1" });
  });

  it("keeps the previous refresh token when the response omits one", async () => {
    // The service rotates it only sometimes. Dropping it here would make the
        // next renewal impossible and force a full login for no reason.
    stub({ access_token: "access-2" });

    const result = await createAuthFlow(client()).renew?.(current, context());

    expect(result?.token).toEqual({
      access: "access-2",
      refresh: "refresh-1",
      userId: "player-42",
    });
  });

  it("adopts a rotated refresh token when the response carries one", async () => {
    stub({ access_token: "access-2", refresh_token: "refresh-2" });

    const result = await createAuthFlow(client()).renew?.(current, context());

    expect(result?.token.refresh).toBe("refresh-2");
  });

  it("carries the user id across, because renewal never repeats it", async () => {
    stub({ access_token: "access-2", refresh_token: "refresh-2" });

    const result = await createAuthFlow(client()).renew?.(current, context());

    expect(result?.token.userId).toBe("player-42");
  });

  it("reports a renewal without a token as a shape change", async () => {
    stub({ detail: "no" });

    await expect(createAuthFlow(client()).renew?.(current, context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("lets a rejected renewal stay auth_failed, so core can fall back to a login", async () => {
    stub({ detail: "expired" }, { status: 401 });

    await expect(createAuthFlow(client()).renew?.(current, context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });

  it("sends the token as a bearer header", () => {
    expect(createAuthFlow(client()).authorize(current)).toEqual({
      authorization: "Bearer access-1",
    });
  });
});
