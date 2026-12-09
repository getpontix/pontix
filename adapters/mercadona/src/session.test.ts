import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ refreshToken: "saved-refresh" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

/** Answers the token exchange, then the cart with the given warehouse header (or none). */
function stub(headers: Record<string, string>, failCartFirst = false) {
  let cartCalls = 0;
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    const target = String(url);
    if (target.endsWith("/auth/tokens/")) {
      return new Response(JSON.stringify({ access_token: "t", customer_id: "42" }), { status: 200 });
    }
    cartCalls += 1;
    if (failCartFirst && cartCalls === 1) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ id: "c", version: 1, lines: [] }), { status: 200, headers });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const cartCalls = (mock: ReturnType<typeof stub>) =>
  mock.mock.calls.filter(([url]) => String(url).includes("/customers/42/cart/"));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the warehouse", () => {
  it("is read from the x-customer-wh header of the cart, once per session", async () => {
    const fetchMock = stub({ "x-customer-wh": "4045" });
    const session = await adapter.createSession(context());

    expect(await session.warehouse()).toBe("4045");
    expect(await session.warehouse()).toBe("4045");
    expect(cartCalls(fetchMock)).toHaveLength(1);
  });

  it("fails as upstream_changed when the header is missing, and does not cache the failure", async () => {
    const fetchMock = stub({});
    const session = await adapter.createSession(context());

    await expect(session.warehouse()).rejects.toMatchObject({ code: "upstream_changed" });
    await expect(session.warehouse()).rejects.toMatchObject({ code: "upstream_changed" });
    expect(cartCalls(fetchMock)).toHaveLength(2);
  });

  it("retries after a failed read instead of remembering the failure", async () => {
    stub({ "x-customer-wh": "4045" }, true);
    const session = await adapter.createSession(context());

    await expect(session.warehouse()).rejects.toThrow();
    expect(await session.warehouse()).toBe("4045");
  });

  it("sends the search to its own host, with no bearer", async () => {
    const fetchMock = stub({ "x-customer-wh": "4045" });
    const session = await adapter.createSession(context());

    await session.searchHttp.request("/search", { method: "POST", body: {} });

    const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(url).toBe("https://tornillos.mercadona.es/search");
    expect((init.headers as Record<string, string>)["authorization"]).toBeUndefined();
    expect((init.headers as Record<string, string>)["origin"]).toBe("https://tienda.mercadona.es");
  });
});
