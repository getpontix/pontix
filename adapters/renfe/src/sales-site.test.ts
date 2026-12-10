import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dwrReply, GENERATE_ID_REPLY, TRAINS_REPLY } from "./__fixtures__/fares.js";
import { SalesSite, type FareSearchParams } from "./sales-site.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no")), list: () => Promise.reject(new Error("no")), open: () => Promise.reject(new Error("no")) },
  };
}

const PARAMS: FareSearchParams = {
  origin: { code: "14223", name: "SANTANDER", city: false },
  destination: { code: "MADRI", name: "MADRID", city: true },
  date: "2026-12-17",
};

/** A response whose `url` says where `fetch` ended up after its redirects; `new Response` cannot set it. */
function reply(body: string, options: { status?: number; url?: string; cookies?: string[]; headers?: Record<string, string> } = {}): Response {
  const headers = new Headers(options.headers);
  for (const cookie of options.cookies ?? []) headers.append("set-cookie", cookie);
  const response = new Response(body, { status: options.status ?? 200, headers });
  Object.defineProperty(response, "url", { value: options.url ?? "" });
  return response;
}

const BASE = "https://venta.renfe.com";
type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** Answers each step of a healthy search; a test overrides one. */
function site(overrides: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    "/vol/home.do": () => reply("<html></html>", { cookies: ["JSESSIONID=abc; Path=/; HttpOnly", "TS01=f5; Path=/"], url: `${BASE}/vol/home.do` }),
    "/vol/dwr/call/plaincall/__System.generateId.dwr": () => reply(GENERATE_ID_REPLY, { cookies: ["DWRSESSIONID=dwr; Path=/"] }),
    "/vol/buscarTren.do": () => reply("<html></html>", { url: `${BASE}/vol/buscarTrenEnlaces.do` }),
    "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr": () => reply(TRAINS_REPLY),
    ...overrides,
  };
  const calls: { path: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    const handler = handlers[path];
    if (handler === undefined) throw new Error(`unexpected request to ${path}`);
    return await handler(url, init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

const headersOf = (init: RequestInit) => init.headers as Record<string, string>;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SalesSite.searchFares", () => {
  it("runs the search in order, carries the cookies, and returns the journeys", async () => {
    const { calls } = site();
    const result = await new SalesSite(context()).searchFares(PARAMS);

    expect(calls.map((call) => call.path)).toEqual([
      "/vol/home.do",
      "/vol/dwr/call/plaincall/__System.generateId.dwr",
      "/vol/buscarTren.do",
      "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr",
    ]);
    expect(result.journeys).toHaveLength(2);
    expect(result.journeys[0]?.cheapestEur).toBe(40.05);

    // The first request has no cookie; the later ones carry what the earlier ones set.
    expect(headersOf(calls[0]!.init)).not.toHaveProperty("cookie");
    expect(headersOf(calls[3]!.init)["cookie"]).toBe("JSESSIONID=abc; TS01=f5; DWRSESSIONID=dwr");
    for (const call of calls) expect(headersOf(call.init)).not.toHaveProperty("authorization");
  });

  it("sends the search form and the train query for the stations and day asked", async () => {
    const { calls } = site();
    await new SalesSite(context()).searchFares(PARAMS);

    const form = new URLSearchParams(calls[2]!.init.body as string);
    expect(form.get("cdgoOrigen")).toBe("0071,14223,14223");
    expect(form.get("cdgoDestino")).toBe("0071,MADRI,null");
    expect(form.get("desDestino")).toBe("MADRID (TODAS)");
    expect(form.get("FechaIdaSel")).toBe("17/12/2026");
    expect(form.get("FechaVueltaSel")).toBe("");

    const body = calls[3]!.init.body as string;
    expect(body).toContain("c0-methodName=getTrainsList");
    expect(body).toContain("c0-e8=string:17%2F12%2F2026");
    expect(body).toContain("c0-e17=string:14223");
    expect(body).toContain("c0-e18=string:MADRI");
    expect(body).toMatch(/scriptSessionId=mAJpGyiZWqnmvayN0tKtd\$New0q\/[0-9a-f]{16}\n/);
    expect(headersOf(calls[3]!.init)["content-type"]).toBe("text/plain");
  });

  it("uses a fresh cookie jar for every search", async () => {
    const { calls } = site();
    const sales = new SalesSite(context());
    await sales.searchFares(PARAMS);
    await sales.searchFares(PARAMS);
    expect(headersOf(calls[4]!.init)).not.toHaveProperty("cookie");
  });

  it("stops when the session-id call fails", async () => {
    const { calls } = site({ "/vol/dwr/call/plaincall/__System.generateId.dwr": () => reply("nope", { status: 500 }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ code: "upstream_unavailable" });
    // One pass: a 500 is not asked again.
    expect(calls.filter((call) => call.path.endsWith("generateId.dwr"))).toHaveLength(1);
  });

  it("says the site changed when the session-id reply holds no id", async () => {
    site({ "/vol/dwr/call/plaincall/__System.generateId.dwr": () => reply(dwrReply("0", "{a:1}")) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ code: "upstream_changed", message: expect.stringMatching(/session id/) });
  });

  it("says the search was not accepted when the form does not lead to the results page", async () => {
    const { calls } = site({ "/vol/buscarTren.do": () => reply("<html>error</html>", { url: `${BASE}/vol/home.do` }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({
      code: "upstream_changed",
      message: expect.stringMatching(/did not accept the search/),
    });
    expect(calls.some((call) => call.path.endsWith("getTrainsList.dwr"))).toBe(false);
  });

  it("reports a Queue-it redirect, plainly, and goes no further", async () => {
    const { calls } = site({
      "/vol/buscarTren.do": () => reply("<html>waiting room</html>", { url: "https://renfe.queue-it.net/?c=renfe&e=sales" }),
    });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({
      code: "upstream_unavailable",
      message: expect.stringMatching(/waiting queue active right now.*Try again later/s),
    });
    expect(calls.map((call) => call.path)).toEqual(["/vol/home.do", "/vol/dwr/call/plaincall/__System.generateId.dwr", "/vol/buscarTren.do"]);
  });

  it("reports a queue at the first request, by its host or its headers, without retrying", async () => {
    const { calls } = site({ "/vol/home.do": () => reply("", { url: "https://q.queue-it.net/queue" }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ message: expect.stringMatching(/waiting queue/) });
    expect(calls).toHaveLength(1);

    site({ "/vol/home.do": () => reply("", { headers: { "x-queueit-connector": "node" } }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ message: expect.stringMatching(/waiting queue/) });
  });

  it("reports a queue page served where a DWR reply was expected", async () => {
    site({ "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr": () => reply("<html><script src='//static.queue-it.net/script/queueclient.min.js'></script></html>") });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ message: expect.stringMatching(/waiting queue/) });
  });

  it("does not take queue-it script tags on the home page for a queue", async () => {
    site({ "/vol/home.do": () => reply("<script src='//static.queue-it.net/script/queueclient.min.js'></script>", { url: `${BASE}/vol/home.do` }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).resolves.toMatchObject({ journeys: expect.any(Array) });
  });

  it("explains a refusal (403) without retrying", async () => {
    const { calls } = site({ "/vol/home.do": () => reply("denied", { status: 403 }) });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({
      code: "upstream_unavailable",
      message: expect.stringMatching(/refused the request \(403\).*get around/),
    });
    expect(calls).toHaveLength(1);
  });

  it("says the site changed when the train reply is malformed", async () => {
    site({ "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr": () => reply('r.handleCallback("1","0",{listadoTrenes:[{a:}]});') });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ code: "upstream_changed" });

    site({ "/vol/dwr/call/plaincall/trainEnlacesManager.getTrainsList.dwr": () => reply("<html>maintenance</html>") });
    await expect(new SalesSite(context()).searchFares(PARAMS)).rejects.toMatchObject({ code: "upstream_changed" });
  });
});
