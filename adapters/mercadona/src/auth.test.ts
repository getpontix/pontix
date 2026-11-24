import { HttpClient, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthFlow } from "./auth.js";

/**
 * The login request is the one part of this adapter that is fully evidenced:
 * endpoint, method and body come from a collection known to work. Only the
 * response envelope was never pinned down, so these tests cover every variant
 * the flow claims to accept.
 */

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ email: "me@example.test", password: "hunter2" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
  };
}

function loginClient(): HttpClient {
  return new HttpClient({
    baseUrl: "https://tienda.mercadona.es/api",
    adapterId: "mercadona",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

function stubFetch(body: unknown, init: ResponseInit = { status: 200 }): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Mercadona auth flow", () => {
  it("posts the declared credentials to the token endpoint", async () => {
    const fetchMock = stubFetch({ access_token: "t", customer_id: 42 });

    await createAuthFlow(loginClient()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The `/api` prefix surviving is not incidental — it is what the URL
    // normalisation in core exists for.
    expect(String(url)).toBe("https://tienda.mercadona.es/api/auth/tokens/");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      username: "me@example.test",
      password: "hunter2",
    });
  });

  it("carries the customer id alongside the token, because every path needs it", async () => {
    stubFetch({ access_token: "abc", customer_id: 42 });

    const result = await createAuthFlow(loginClient()).login(context());

    expect(result.token).toEqual({ access: "abc", customerId: "42" });
    // No expiry is published, so core must fall back to reactive recovery.
    expect(result.expiresAt).toBeUndefined();
  });

  it.each([
    ["flat snake_case", { access_token: "abc", customer_id: 42 }],
    ["flat camelCase", { accessToken: "abc", customerId: 42 }],
    ["bare token key", { token: "abc", customer: { id: 42 } }],
    ["nested envelope", { data: { access_token: "abc", customer_id: 42 } }],
    ["user object", { access_token: "abc", user: { customer_id: 42 } }],
  ])("reads the token from a %s response", async (_label, body) => {
    stubFetch(body);

    const result = await createAuthFlow(loginClient()).login(context());

    expect(result.token).toEqual({ access: "abc", customerId: "42" });
  });

  it("declares no renewal, because the service offers no refresh endpoint", () => {
    expect(createAuthFlow(loginClient()).renew).toBeUndefined();
  });

  it("sends the token as a bearer header", () => {
    expect(createAuthFlow(loginClient()).authorize({ access: "abc", customerId: "42" })).toEqual({
      authorization: "Bearer abc",
    });
  });

  it.each([
    ["nothing usable at all", { detail: "ok" }],
    // Each of these has the *other* field, so the rejection can only come from
    // the one under test. A mutation showed why that matters: with `required`
    // deleted from the token definition, a fixture missing both still threw —
    // on the customer id — and the suite reported nothing wrong.
    ["a customer id and no token", { customer_id: 42 }],
    ["a token and no customer id", { access_token: "abc" }],
  ])("treats a 200 with %s as a shape change, not a credential problem", async (_label, body) => {
    stubFetch(body);

    await expect(createAuthFlow(loginClient()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "mercadona",
    });
  });

  it("lets a rejection stay auth_failed, so core can decide to give up", async () => {
    // Wrong password arrives as a 401. Core turns that into the terminal
    // auth_required only after a recovery attempt also fails.
    stubFetch({ detail: "invalid credentials" }, { status: 401 });

    await expect(createAuthFlow(loginClient()).login(context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });

  it("never puts the password in the error when the shape is wrong", async () => {
    stubFetch({ detail: "ok" });

    let message = "";
    try {
      await createAuthFlow(loginClient()).login(context());
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toContain("hunter2");
    expect(message).toContain("Keys received");
  });
});
