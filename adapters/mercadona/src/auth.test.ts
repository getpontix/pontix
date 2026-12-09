import { HttpClient, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthFlow } from "./auth.js";

/**
 * Mercadona's password login needs a reCAPTCHA token a server cannot mint, so
 * the session is a refresh token the person obtained by signing in in a
 * browser. The request, the rotation and the refusal are what these tests pin.
 */

function context(
  credentials: Record<string, string> = { refreshToken: "saved-refresh" },
  persistCredential: AdapterContext["persistCredential"] = async () => undefined,
): AdapterContext {
  return {
    credentials: Object.freeze(credentials),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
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

const GOOD = { access_token: "abc", customer_id: 42, refresh_token: "saved-refresh" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Mercadona auth flow", () => {
  it("posts the saved refresh token, and nothing else, to the token endpoint", async () => {
    const fetchMock = stubFetch(GOOD);

    await createAuthFlow(loginClient()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // The `/api` prefix surviving is not incidental — it is what the URL
    // normalisation in core exists for.
    expect(String(url)).toBe("https://tienda.mercadona.es/api/auth/tokens/");
    expect(init.method).toBe("POST");
    // No username, no password and no reCAPTCHA token: this route needs none.
    expect(JSON.parse(String(init.body))).toEqual({ refresh_token: "saved-refresh" });
  });

  it("carries the customer id alongside the token, because every path needs it", async () => {
    stubFetch(GOOD);

    const result = await createAuthFlow(loginClient()).login(context());

    expect(result.token).toEqual({ access: "abc", customerId: "42" });
    // No expiry is published, so core must fall back to reactive recovery.
    expect(result).not.toHaveProperty("expiresAt");
  });

  it("declares no renewal: the refresh is the login", () => {
    expect(createAuthFlow(loginClient()).renew).toBeUndefined();
  });

  it("sends the token as a bearer header", () => {
    expect(createAuthFlow(loginClient()).authorize({ access: "abc", customerId: "42" })).toEqual({
      authorization: "Bearer abc",
    });
  });

  describe("a rotated refresh token", () => {
    it("is saved, and used by the next exchange instead of the one in the frozen credentials", async () => {
      const persist = vi.fn(async () => undefined);
      const fetchMock = stubFetch({ ...GOOD, refresh_token: "rotated" });
      const flow = createAuthFlow(loginClient());

      await flow.login(context(undefined, persist));
      await flow.login(context(undefined, persist));

      expect(persist).toHaveBeenCalledTimes(1);
      expect(persist).toHaveBeenCalledWith("refreshToken", "rotated");
      const bodies = fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)));
      expect(bodies).toEqual([{ refresh_token: "saved-refresh" }, { refresh_token: "rotated" }]);
    });

    it("is not saved when the response repeats the one in use", async () => {
      const persist = vi.fn(async () => undefined);
      stubFetch(GOOD);

      await createAuthFlow(loginClient()).login(context(undefined, persist));

      expect(persist).not.toHaveBeenCalled();
    });

    it("is not saved when the response carries none", async () => {
      const persist = vi.fn(async () => undefined);
      stubFetch({ access_token: "abc", customer_id: 42 });

      const result = await createAuthFlow(loginClient()).login(context(undefined, persist));

      expect(persist).not.toHaveBeenCalled();
      expect(result.token.access).toBe("abc");
    });

    it("shares one exchange between concurrent callers, so a token is never spent twice", async () => {
      const fetchMock = stubFetch({ ...GOOD, refresh_token: "rotated" });
      const flow = createAuthFlow(loginClient());

      await Promise.all([flow.login(context()), flow.login(context())]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("a token Mercadona no longer accepts", () => {
    it.each([
      [400, { errors: [{ detail: "No valid credentials found", code: "invalid" }] }],
      [401, { detail: "invalid token" }],
    ])("is auth_required when the answer is %i, never upstream_unavailable", async (status, body) => {
      stubFetch(body, { status });

      await expect(createAuthFlow(loginClient()).login(context())).rejects.toMatchObject({
        code: "auth_required",
        adapterId: "mercadona",
        message: expect.stringContaining("did not accept the saved session; sign in again"),
      });
    });

    it("keeps a server error as an upstream failure, since signing in again would not help", async () => {
      stubFetch({ detail: "boom" }, { status: 500 });

      await expect(createAuthFlow(loginClient()).login(context())).rejects.toMatchObject({
        code: "upstream_unavailable",
      });
    });

    it("never puts the token in the error", async () => {
      stubFetch({ detail: "no" }, { status: 400 });

      let message = "";
      try {
        await createAuthFlow(loginClient()).login(context());
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).not.toContain("saved-refresh");
    });
  });

  it.each([
    ["nothing usable at all", { detail: "ok" }],
    // Each of these has the *other* field, so the rejection can only come from
    // the one under test: with `required` deleted from the definition, a
    // fixture missing both would still throw — on the other field.
    ["a customer id and no token", { customer_id: 42 }],
    ["a token and no customer id", { access_token: "abc" }],
  ])("treats a 200 with %s as a shape change, not a credential problem", async (_label, body) => {
    stubFetch(body);

    await expect(createAuthFlow(loginClient()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "mercadona",
    });
  });

  it("never puts the refresh token in the error when the shape is wrong", async () => {
    stubFetch({ detail: "ok" });

    let message = "";
    try {
      await createAuthFlow(loginClient()).login(context());
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toContain("saved-refresh");
    expect(message).toContain("Keys received");
  });
});
