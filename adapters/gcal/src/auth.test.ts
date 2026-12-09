import { HttpClient, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefreshTokenRefused, createAuthFlow } from "./auth.js";

/**
 * Sign-in here is not a login: there is no password and no browser step at
 * runtime. The operator obtains a refresh token out of band and it is a
 * credential like any other, so the whole flow is one exchange — which is why
 * these tests are mostly about what that one exchange can answer.
 */

const CREDENTIALS = {
  clientId: "client-id.apps.example.test",
  clientSecret: "client-secret-value",
  refreshToken: "refresh-token-value",
};

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ ...CREDENTIALS }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function client(): HttpClient {
  return new HttpClient({
    baseUrl: "https://oauth2.googleapis.com",
    adapterId: "gcal",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

function stub(body: unknown, init: ResponseInit = { status: 200 }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const TOKEN = {
  access_token: "access-1",
  expires_in: 3599,
  scope: "https://www.googleapis.com/auth/calendar.events",
  token_type: "Bearer",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the refresh-token exchange", () => {
  it("posts the four parameters, form-encoded, to Google's token endpoint", async () => {
    const fetchMock = stub(TOKEN);

    await createAuthFlow(client()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe("https://oauth2.googleapis.com/token");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    // A string, not a JSON document: `"a=1&b=2"` with its quotes is a body
    // Google answers with 400, and the reason would not be in the answer.
    expect(typeof init.body).toBe("string");
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      client_id: CREDENTIALS.clientId,
      client_secret: CREDENTIALS.clientSecret,
      refresh_token: CREDENTIALS.refreshToken,
      grant_type: "refresh_token",
    });
  });

  it("encodes a credential that contains form metacharacters instead of splitting on it", async () => {
    const fetchMock = stub(TOKEN);
    const awkward = context();
    const credentials = { ...CREDENTIALS, clientSecret: "a&b=c d+e" };

    await createAuthFlow(client()).login({ ...awkward, credentials });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URLSearchParams(String(init.body)).get("client_secret")).toBe("a&b=c d+e");
  });

  it("returns the access token and the moment it stops working", async () => {
    stub(TOKEN);

    const before = Date.now();
    const result = await createAuthFlow(client()).login(context());
    const after = Date.now();

    expect(result.token).toEqual({ access: "access-1" });
    // `expires_in` is seconds from now, and core wants epoch milliseconds. This
    // is what makes the connector renew on schedule instead of on a rejection.
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 3_599_000);
    expect(result.expiresAt).toBeLessThanOrEqual(after + 3_599_000);
  });

  it.each([
    ["absent", undefined],
    ["zero", 0],
    ["negative", -5],
    ["not a number", "soon"],
    ["null", null],
  ])("reports no expiry when expires_in is %s, so core recovers reactively", async (_label, value) => {
    // Better to learn a token died from a rejection than to schedule a renewal
    // from a number nobody can interpret.
    stub({ ...TOKEN, expires_in: value });

    const result = await createAuthFlow(client()).login(context());

    expect(result.token).toEqual({ access: "access-1" });
    expect(result.expiresAt).toBeUndefined();
  });

  it.each([
    ["no access token", { expires_in: 3599 }],
    ["an empty access token", { ...TOKEN, access_token: "" }],
    ["a null access token", { ...TOKEN, access_token: null }],
  ])("reports a 200 with %s as a shape change, never as a bearer token called \"null\"", async (_label, body) => {
    stub(body);

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "gcal",
    });
  });

  it("presents the token as a bearer header", () => {
    expect(createAuthFlow(client()).authorize({ access: "access-1" })).toEqual({
      authorization: "Bearer access-1",
    });
  });

  it("has no separate renewal, because the refresh token is the renewal", () => {
    expect(createAuthFlow(client()).renew).toBeUndefined();
  });
});

describe("a refused refresh token", () => {
  it("is an operator action that names the 7-day expiry and what to do", async () => {
    stub({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, { status: 400 });

    const failure = await createAuthFlow(client())
      .login(context())
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(RefreshTokenRefused);
    expect(failure).toMatchObject({ code: "auth_required", adapterId: "gcal" });
    const message = (failure as Error).message;
    // The cause every operator will actually meet: a Cloud project left in
    // "Testing" issues refresh tokens that die after a week.
    expect(message).toContain("Testing");
    expect(message).toContain("7 days");
    expect(message).toContain("new refresh token");
    expect(message).toContain("PONTIX_GCAL_REFRESH_TOKEN");
  });

  it("never carries a credential value", async () => {
    stub({ error: "invalid_grant" }, { status: 400 });

    const failure = await createAuthFlow(client())
      .login(context())
      .then(
        () => new Error("expected the login to fail"),
        (error: unknown) => error as Error,
      );

    for (const value of Object.values(CREDENTIALS)) {
      expect(failure.message).not.toContain(value);
    }
  });

  it("does not treat a rejected client as a refused token", async () => {
    // invalid_client is a 401: the client id or secret is wrong. Telling the
    // operator their token expired would send them to mint one that fails the
    // same way. That rejection keeps core's own wording.
    stub({ error: "invalid_client" }, { status: 401 });

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });

  it("leaves every other failure alone", async () => {
    // Only a 400 is reinterpreted. A 404 is the endpoint moving, and latching
    // the operator out for that would hide a real outage behind a token chore.
    stub({ error: "not_found" }, { status: 404 });

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
  });
});
