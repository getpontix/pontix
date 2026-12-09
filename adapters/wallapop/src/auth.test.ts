import { HttpClient, PontixError, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefreshTokenRefused, createAuthFlow } from "./auth.js";

const CREDENTIALS = { refreshToken: "refresh-token-value" };

function context(persistCredential: AdapterContext["persistCredential"] = async () => undefined): AdapterContext {
  return {
    credentials: Object.freeze({ ...CREDENTIALS }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function sentToken(fetchMock: ReturnType<typeof vi.fn>, call: number): string | null {
  const [, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return new URLSearchParams(String(init.body)).get("refresh_token");
}

function client(): HttpClient {
  return new HttpClient({
    baseUrl: "https://accounts.wallapop.com",
    adapterId: "wallapop",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

function stub(body: unknown, init: ResponseInit = { status: 200 }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const TOKEN = { access_token: "access-1", expires_in: 300, refresh_token: "rotated", token_type: "Bearer" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the refresh-token exchange", () => {
  it("posts the three parameters, form-encoded, to the Keycloak token endpoint", async () => {
    const fetchMock = stub(TOKEN);

    await createAuthFlow(client()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe(
      "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/token",
    );
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(typeof init.body).toBe("string");
    // The public client id is the literal `ios`, and there is no secret to send.
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: "refresh_token",
      client_id: "ios",
      refresh_token: CREDENTIALS.refreshToken,
    });
  });

  it("returns the access token and the moment it stops working", async () => {
    stub(TOKEN);

    const before = Date.now();
    const result = await createAuthFlow(client()).login(context());
    const after = Date.now();

    expect(result.token).toEqual({ access: "access-1" });
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 300_000);
    expect(result.expiresAt).toBeLessThanOrEqual(after + 300_000);
  });

  it("reports no expiry when expires_in is unusable, so core recovers reactively", async () => {
    stub({ ...TOKEN, expires_in: "soon" });

    const result = await createAuthFlow(client()).login(context());

    expect(result.token).toEqual({ access: "access-1" });
    expect(result.expiresAt).toBeUndefined();
  });

  it.each([
    ["no access token", { expires_in: 300 }],
    ["an empty access token", { ...TOKEN, access_token: "" }],
    ["a null access token", { ...TOKEN, access_token: null }],
  ])("reports a 200 with %s as a shape change, never as a bearer token called \"null\"", async (_label, body) => {
    stub(body);

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "wallapop",
    });
  });

  it("presents the token as a bearer header", () => {
    expect(createAuthFlow(client()).authorize({ access: "access-1" })).toEqual({
      authorization: "Bearer access-1",
    });
  });

  it("has no separate renewal, because the refresh exchange is the renewal", () => {
    expect(createAuthFlow(client()).renew).toBeUndefined();
  });
});

describe("a refused refresh token", () => {
  it("is an operator action that says how to sign in again", async () => {
    stub({ error: "invalid_grant" }, { status: 400 });

    const failure = await createAuthFlow(client())
      .login(context())
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(RefreshTokenRefused);
    expect(failure).toMatchObject({ code: "auth_required", adapterId: "wallapop" });
    expect((failure as Error).message).toContain("pontix login wallapop");
    expect((failure as Error).message).not.toContain(CREDENTIALS.refreshToken);
  });

  it("does not treat a rejected client as a refused token", async () => {
    stub({ error: "invalid_client" }, { status: 401 });

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });
});

describe("a rotated refresh token", () => {
  it("is persisted under the refresh token field and used for the next exchange", async () => {
    const fetchMock = stub(TOKEN);
    const persist = vi.fn(async () => undefined);
    const flow = createAuthFlow(client());
    const ctx = context(persist);

    await flow.login(ctx);
    await flow.login(ctx);

    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith("refreshToken", "rotated");
    expect(sentToken(fetchMock, 0)).toBe(CREDENTIALS.refreshToken);
    expect(sentToken(fetchMock, 1)).toBe("rotated");
  });

  it("is not persisted when the response repeats the token it was sent", async () => {
    const fetchMock = stub({ ...TOKEN, refresh_token: CREDENTIALS.refreshToken });
    const persist = vi.fn(async () => undefined);
    const flow = createAuthFlow(client());

    await flow.login(context(persist));
    await flow.login(context(persist));

    expect(persist).not.toHaveBeenCalled();
    expect(sentToken(fetchMock, 1)).toBe(CREDENTIALS.refreshToken);
  });

  it("is not persisted when the response carries none", async () => {
    stub({ access_token: "access-1", expires_in: 300 });
    const persist = vi.fn(async () => undefined);

    await createAuthFlow(client()).login(context(persist));

    expect(persist).not.toHaveBeenCalled();
  });

  it("surfaces a contract error from persistCredential instead of swallowing it", async () => {
    stub(TOKEN);
    const ctx = context(async () => {
      throw new PontixError("invalid_input", "undeclared field");
    });

    await expect(createAuthFlow(client()).login(ctx)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("starts a new session from the freshly resolved credentials, not a token an earlier one rotated", async () => {
    const fetchMock = stub(TOKEN);

    await createAuthFlow(client()).login(context());
    await createAuthFlow(client()).login(context());

    expect(sentToken(fetchMock, 0)).toBe(CREDENTIALS.refreshToken);
    expect(sentToken(fetchMock, 1)).toBe(CREDENTIALS.refreshToken);
  });

  it("is exchanged once when several calls refresh at the same time", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify(TOKEN), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const persist = vi.fn(async () => undefined);
    const flow = createAuthFlow(client());
    const ctx = context(persist);

    const all = Promise.all([flow.login(ctx), flow.login(ctx), flow.login(ctx)]);
    release();
    const results = await all;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.token.access)).toEqual(["access-1", "access-1", "access-1"]);
  });
});
