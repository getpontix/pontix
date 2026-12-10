import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DIESEL_PAYLOAD, FULL_PAYLOAD, PRODUCTS, PROVINCES } from "./__fixtures__/payloads.js";
import adapter from "./index.js";
import { BASE_URL, PRICES_TTL_MS } from "./session.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store")), list: () => Promise.reject(new Error("no file store")), open: () => Promise.reject(new Error("no file store")) },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function routes(overrides: Record<string, () => Response> = {}) {
  const table: Record<string, () => Response> = {
    "/Listados/ProductosPetroliferos/": () => json(PRODUCTS),
    "/Listados/Provincias/": () => json(PROVINCES),
    "/EstacionesTerrestres/FiltroProducto/4": () => json(DIESEL_PAYLOAD),
    "/EstacionesTerrestres/": () => json(FULL_PAYLOAD),
    ...overrides,
  };
  return vi.fn(async (url: string, _init?: RequestInit) => {
    const handler = table[url.replace(BASE_URL, "")];
    return handler === undefined ? new Response("not found", { status: 404 }) : handler();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the session", () => {
  it("is anonymous: JSON accepted, an honest user agent, no cookie or authorization", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await session.products();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/Listados/ProductosPetroliferos/`);
    const headers = init.headers as Record<string, string>;
    expect(headers["accept"]).toBe("application/json");
    expect(headers["user-agent"]).toContain("pontix-fuel");
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("fetches one product's list once for concurrent callers, then serves it from memory", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const [first, second] = await Promise.all([session.stationsFor("4"), session.stationsFor("4")]);
    const third = await session.stationsFor("4");

    expect(first).toBe(second);
    expect(third).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${BASE_URL}/EstacionesTerrestres/FiltroProducto/4`);
  });

  it("keeps the product lists and the full list apart", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await session.stationsFor("4");
    await session.allStations();
    await session.allStations();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks again after 30 minutes", async () => {
    vi.useFakeTimers();
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await session.stationsFor("4");
    vi.advanceTimersByTime(PRICES_TTL_MS - 1000);
    await session.stationsFor("4");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    await session.stationsFor("4");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not cache a result that is not OK: the next call asks again", async () => {
    let calls = 0;
    const fetchMock = routes({
      "/EstacionesTerrestres/FiltroProducto/4": () => json(++calls === 1 ? { ...DIESEL_PAYLOAD, ResultadoConsulta: "ERROR" } : DIESEL_PAYLOAD),
    });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await expect(session.stationsFor("4")).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect((await session.stationsFor("4")).stations).toHaveLength(DIESEL_PAYLOAD.ListaEESSPrecio.length);
  });

  it("reports an HTTP 5xx as upstream_unavailable", async () => {
    vi.stubGlobal("fetch", routes({ "/Listados/Provincias/": () => new Response("down", { status: 501 }) }));
    const session = await adapter.createSession(context());
    await expect(session.provinces()).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 501 });
  });

  it("reports a retryable 503 as upstream_unavailable once the retries are spent", async () => {
    vi.useFakeTimers();
    const fetchMock = routes({ "/EstacionesTerrestres/": () => new Response("busy", { status: 503 }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const failing = expect(session.allStations()).rejects.toMatchObject({ code: "upstream_unavailable" });
    await vi.advanceTimersByTimeAsync(10_000);
    await failing;
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("calls a body that is not JSON upstream_changed", async () => {
    vi.stubGlobal("fetch", routes({ "/Listados/ProductosPetroliferos/": () => new Response("<html>", { status: 200 }) }));
    const session = await adapter.createSession(context());
    await expect(session.products()).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("starts without touching the network, so a slow Ministry host never holds up the server", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await session.healthcheck();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
