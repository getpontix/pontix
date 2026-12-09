import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";

/**
 * The e2e suite always sets the base-URL override, so without this file the
 * branch every real user takes — the hardcoded default — would be exercised by
 * nothing, and an inverted check or an always-winning override would ship
 * silently. `fetch` is stubbed, so no request leaves the machine.
 */

function context(credentials: Record<string, string>): AdapterContext {
  return {
    credentials: Object.freeze(credentials),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function stubLogin(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ access_token: "t", customer_id: "42" }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Mercadona adapter session", () => {
  const CREDENTIALS = { refreshToken: "saved-refresh" };

  it("talks to the real storefront when no override is declared", async () => {
    const fetchMock = stubLogin();

    const session = await adapter.createSession(context(CREDENTIALS));
    await session.auth.token();

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://tienda.mercadona.es/api/auth/tokens/",
    );
  });

  it("honours the override when one is declared", async () => {
    const fetchMock = stubLogin();

    const session = await adapter.createSession(
      context({ ...CREDENTIALS, baseUrl: "http://127.0.0.1:9/api" }),
    );
    await session.auth.token();

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://127.0.0.1:9/api/auth/tokens/");
  });

  it("declares the base URL as test-only, so no front end offers it", () => {
    const field = adapter.credentials.fields.find((candidate) => candidate.name === "baseUrl");

    expect(field?.testOnly).toBe(true);
    expect(field?.env).toBe("PONTIX_MERCADONA_BASE_URL");
  });

  it("keeps the session in one secret refresh token that only signing in can set", () => {
    const [field, ...rest] = adapter.credentials.fields.filter((candidate) => candidate.name !== "baseUrl");

    expect(rest).toEqual([]);
    expect(field).toMatchObject({ name: "refreshToken", secret: true, required: true, setBy: "login" });
    // The password login needs a reCAPTCHA token Pontix never mints.
    const names = adapter.credentials.fields.map((candidate) => candidate.name);
    expect(names).not.toContain("email");
    expect(names).not.toContain("password");
  });

  it("declares the browser sign-in as data, capturing the refresh token into its own credential", () => {
    expect(adapter.browserLogin).toEqual({
      startUrl: "https://tienda.mercadona.es/",
      capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
    });
    // The same route the adapter refreshes against, on the same origin it talks to.
    expect(adapter.browserLogin?.capture.path).toBe("/api/auth/tokens/");
    expect(adapter.credentials.fields.map((field) => field.name)).toContain(adapter.browserLogin?.capture.into);
  });

  it("has exactly these write tools, each of which the write gate can hold back by name", () => {
    expect(adapter.tools.filter((tool) => !tool.readOnly).map((tool) => tool.name)).toEqual([
      "add_to_cart",
      "remove_from_cart",
      "create_shopping_list",
      "add_to_shopping_list",
      "remove_from_shopping_list",
      "delete_shopping_list",
    ]);
    expect(adapter.sourceKind).toBe("private_api");
  });
});
