import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ refreshToken: "refresh-token-value" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

const TOKEN = { access_token: "access-1", expires_in: 300, token_type: "Bearer" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the healthcheck", () => {
  it("exchanges the token first, then reads users/me with it", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).startsWith("https://accounts.wallapop.com/") ? json(TOKEN) : json({ id: "x" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await session.healthcheck();

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "https://accounts.wallapop.com/realms/wallapop-internal/protocol/openid-connect/token",
      "https://api.wallapop.com/api/v3/users/me",
    ]);
    const apiCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect((apiCall[1].headers as Record<string, string>)["authorization"]).toBe("Bearer access-1");
  });

  it("reports a refused credential as one, without calling the API at all", async () => {
    const fetchMock = vi.fn(async (_url: string) => json({ error: "invalid_grant" }, 400));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());

    await expect(session.healthcheck()).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock.mock.calls.every((call) => String(call[0]).startsWith("https://accounts.wallapop.com/"))).toBe(
      true,
    );
  });
});

describe("a PUT through the signed-in client", () => {
  it("carries the bearer and a JSON body, and accepts an empty 204", async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).startsWith("https://accounts.wallapop.com/") ? json(TOKEN) : new Response(null, { status: 204 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    const response = await session.http.request("/api/v3/items/abc123def456/favorite", {
      method: "PUT",
      body: { favorited: true },
    });

    expect(response.status).toBe(204);
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.wallapop.com/api/v3/items/abc123def456/favorite");
    expect(init.method).toBe("PUT");
    expect(init.body).toBe('{"favorited":true}');
    expect(init.headers as Record<string, string>).toMatchObject({
      authorization: "Bearer access-1",
      "content-type": "application/json",
    });
  });
});
