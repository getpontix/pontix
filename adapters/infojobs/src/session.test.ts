import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the session", () => {
  it("reads the search endpoint anonymously, with a browser User-Agent and no cookies or token", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await session.healthcheck();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://www.infojobs.net/webapp/offers/search?keyword=a&page=1");
    const headers = init.headers as Record<string, string>;
    expect(headers["accept"]).toBe("application/json");
    expect(headers["user-agent"]).toMatch(/^Mozilla\/5\.0 /);
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("reports a refusal as an upstream failure, once, without retrying a 456", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response("", { status: 456 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await expect(session.healthcheck()).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
