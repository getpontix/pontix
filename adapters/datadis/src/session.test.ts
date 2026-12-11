import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "./__fixtures__/context.js";
import {
  CONSUMPTION_NOVEMBER,
  CONTRACTS,
  MAX_POWER_NOVEMBER,
  SUPPLIES,
} from "./__fixtures__/payloads.js";
import adapter from "./index.js";
import { BASE_URL, CACHE_TTL_MS } from "./session.js";

const TOKEN = "aaa.bbb.ccc";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Handler = (url: URL, init: RequestInit) => Response;

/** Answers the sign-in with a token and every other path from the table, 404 otherwise. */
function routes(overrides: Record<string, Handler> = {}) {
  const table: Record<string, Handler> = {
    "/nikola-auth/tokens/login": () => new Response(TOKEN, { status: 200 }),
    "/api-private/api/get-supplies-v2": () => json(SUPPLIES),
    "/api-private/api/get-contract-detail-v2": () => json(CONTRACTS),
    "/api-private/api/get-consumption-data-v2": () => json(CONSUMPTION_NOVEMBER),
    "/api-private/api/get-max-power-v2": () => json(MAX_POWER_NOVEMBER),
    ...overrides,
  };
  return vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const handler = table[parsed.pathname];
    return handler === undefined ? new Response("not found", { status: 404 }) : handler(parsed, init ?? {});
  });
}

const dataCalls = (fetchMock: ReturnType<typeof routes>) =>
  fetchMock.mock.calls.filter(([url]) => !String(url).includes("/nikola-auth/"));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the session", () => {
  it("signs in once, then sends the bearer on every data call", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    const [supply] = await session.supplies();
    await session.contracts(supply!);
    await session.maxPower(supply!, "2026-11");

    const logins = fetchMock.mock.calls.filter(([url]) => String(url).includes("/nikola-auth/"));
    expect(logins).toHaveLength(1);
    for (const [, init] of dataCalls(fetchMock)) {
      expect((init?.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("asks for one month at a time, with the supply's distributor code and point type", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    await session.consumption(supply!, "2026-11");

    const [url] = dataCalls(fetchMock).at(-1) as unknown as [string];
    const query = new URL(url).searchParams;
    expect(Object.fromEntries(query)).toEqual({
      cups: "ES0000000000000000AB0F",
      distributorCode: "2",
      startDate: "2026/11",
      endDate: "2026/11",
      measurementType: "0",
      pointType: "5",
    });
  });

  it("does not ask the same query again, and shares one fetch between concurrent callers", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    const [first, second] = await Promise.all([session.consumption(supply!, "2026-11"), session.consumption(supply!, "2026-11")]);
    const third = await session.consumption(supply!, "2026-11");
    await session.supplies();

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("consumption"))).toHaveLength(1);
    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("supplies"))).toHaveLength(1);
  });

  it("keeps two months apart", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    await session.consumption(supply!, "2026-10");
    await session.consumption(supply!, "2026-11");

    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("consumption"))).toHaveLength(2);
  });

  it("caches an empty month too, so the daily allowance is not spent twice", async () => {
    const fetchMock = routes({ "/api-private/api/get-consumption-data-v2": () => json({ timeCurve: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    expect(await session.consumption(supply!, "2026-11")).toEqual([]);
    expect(await session.consumption(supply!, "2026-11")).toEqual([]);

    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("consumption"))).toHaveLength(1);
  });

  it("reads an empty body as no rows, and caches that", async () => {
    const fetchMock = routes({ "/api-private/api/get-max-power-v2": () => new Response("", { status: 200 }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    expect(await session.maxPower(supply!, "2026-11")).toEqual([]);
    expect(await session.maxPower(supply!, "2026-11")).toEqual([]);
    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("max-power"))).toHaveLength(1);
  });

  it("asks again after 24 hours", async () => {
    vi.useFakeTimers();
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await session.supplies();
    vi.advanceTimersByTime(CACHE_TTL_MS - 1000);
    await session.supplies();
    expect(dataCalls(fetchMock)).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    await session.supplies();
    expect(dataCalls(fetchMock)).toHaveLength(2);
  });

  it("does not cache a refused answer: the next call asks again", async () => {
    let calls = 0;
    const fetchMock = routes({ "/api-private/api/get-supplies-v2": () => (++calls === 1 ? new Response("down", { status: 404 }) : json(SUPPLIES)) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await expect(session.supplies()).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(await session.supplies()).toHaveLength(1);
  });

  it("maps a 429 to rate_limited and says Datadis allows each query about once a day", async () => {
    const fetchMock = routes({ "/api-private/api/get-consumption-data-v2": () => new Response("Too Many Requests", { status: 429 }) });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    const failing = expect(session.consumption(supply!, "2026-11")).rejects.toMatchObject({
      code: "rate_limited",
      message: expect.stringContaining("once every 24 hours"),
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await failing;
  });

  it("reports a 5xx as upstream_unavailable once its one repeat is spent", async () => {
    vi.useFakeTimers();
    const fetchMock = routes({ "/api-private/api/get-max-power-v2": () => new Response("bad gateway", { status: 502 }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();

    const failing = expect(session.maxPower(supply!, "2026-11")).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 502 });
    await vi.advanceTimersByTimeAsync(10_000);
    await failing;
    expect(dataCalls(fetchMock).filter(([url]) => String(url).includes("max-power"))).toHaveLength(2);
  });

  it("reports an answer that is not JSON as upstream_changed", async () => {
    vi.stubGlobal("fetch", routes({ "/api-private/api/get-supplies-v2": () => new Response("<html>", { status: 200 }) }));
    const session = await adapter.createSession(context());
    await expect(session.supplies()).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("explains a 400 as a rejected query, not an outage", async () => {
    vi.stubGlobal("fetch", routes({ "/api-private/api/get-supplies-v2": () => new Response("bad", { status: 400 }) }));
    const session = await adapter.createSession(context());
    await expect(session.supplies()).rejects.toMatchObject({ code: "invalid_input", upstreamStatus: 400 });
  });

  it("signs in again once when the token is rejected, then repeats the call", async () => {
    let supplyCalls = 0;
    const fetchMock = routes({ "/api-private/api/get-supplies-v2": () => (++supplyCalls === 1 ? new Response("expired", { status: 401 }) : json(SUPPLIES)) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    expect(await session.supplies()).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/nikola-auth/"))).toHaveLength(2);
  });

  it("latches a refused login: the second call does not post the password again", async () => {
    const fetchMock = routes({ "/nikola-auth/tokens/login": () => new Response("Bad credentials", { status: 500 }) });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await expect(session.supplies()).rejects.toMatchObject({ code: "auth_required" });
    await expect(session.supplies()).rejects.toMatchObject({ code: "auth_required" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not latch on a login outage: the next call signs in again", async () => {
    let logins = 0;
    const fetchMock = routes({
      "/nikola-auth/tokens/login": () => (++logins === 1 ? new Response("Internal Server Error", { status: 500 }) : new Response(TOKEN, { status: 200 })),
    });
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await expect(session.supplies()).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(await session.supplies()).toHaveLength(1);
    expect(logins).toBe(2);
  });

  it("refuses a month that is not YYYY-MM before sending anything", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    const [supply] = await session.supplies();
    const before = fetchMock.mock.calls.length;

    await expect(session.consumption(supply!, "2026/11")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(session.maxPower(supply!, "2026-13")).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchMock.mock.calls.length).toBe(before);
  });

  it("sends credentials only to https hosts or a local stub", async () => {
    await expect(adapter.createSession(context({ nif: "1", password: "2", baseUrl: "http://evil.example.test" }))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(adapter.createSession(context({ nif: "1", password: "2", baseUrl: "nonsense" }))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(adapter.createSession(context({ nif: "1", password: "2", baseUrl: "http://127.0.0.1:9999" }))).resolves.toBeDefined();
  });

  it("keeps the NIF, the password and the token out of every data URL, log line and error", async () => {
    vi.useFakeTimers();
    const fetchMock = routes({ "/api-private/api/get-max-power-v2": () => new Response("busy", { status: 503 }) });
    vi.stubGlobal("fetch", fetchMock);
    const ctx = context({ nif: "12345678Z", password: "hunter2" });
    const session = await adapter.createSession(ctx);
    const [supply] = await session.supplies();

    const failing = session.maxPower(supply!, "2026-11").catch((e: unknown) => e as Error);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = await failing;

    const secrets = ["12345678Z", "hunter2", TOKEN];
    const dataUrls = dataCalls(fetchMock).map(([url]) => String(url)).join("\n");
    const logs = JSON.stringify([ctx.logger.warn, ctx.logger.info, ctx.logger.debug, ctx.logger.error].map((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls));
    for (const secret of secrets) {
      expect(dataUrls).not.toContain(secret);
      expect(logs).not.toContain(secret);
      expect(`${(error as Error).message} ${JSON.stringify(error)}`).not.toContain(secret);
    }
  });

  it("proves the credentials at start without spending a data query", async () => {
    const fetchMock = routes();
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());

    await session.healthcheck();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${BASE_URL}/nikola-auth/tokens/login`);
  });

  it("declares the NIF and the password as secrets, and the base URL as testing only", () => {
    const fields = Object.fromEntries(adapter.credentials.fields.map((field) => [field.name, field]));
    expect(fields["nif"]).toMatchObject({ env: "PONTIX_DATADIS_NIF", secret: true, required: true });
    expect(fields["password"]).toMatchObject({ env: "PONTIX_DATADIS_PASSWORD", secret: true, required: true });
    expect(fields["baseUrl"]).toMatchObject({ required: false, testOnly: true });
  });
});
