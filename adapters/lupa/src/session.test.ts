import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD, envelope, fakeApi, fakeToken, testContext } from "./__fixtures__/api.js";
import adapter from "./index.js";
import { APP_UUID } from "./ids.js";
import { unwrapEnvelope } from "./session.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const OK = { ok: 1 };

describe("the session's instance id", () => {
  it("takes the instance id the API hands out, sends it back, and saves it for the next start", async () => {
    const { fetchMock, seen } = fakeApi({ getProvinces: () => envelope([]) });
    vi.stubGlobal("fetch", fetchMock);
    const persist = vi.fn(async () => undefined);

    const session = await adapter.createSession(testContext({}, persist));
    await session.data("getProvinces");
    await session.data("getProvinces");

    // One call with no instance (it mints one), then the real calls carrying it.
    expect(seen.map((s) => s.headers["lbinstanceid"] ?? "-")).toEqual(["-", "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000001"]);
    expect(persist).toHaveBeenCalledExactlyOnceWith("instanceId", "00000000-0000-4000-8000-000000000001");
  });

  it("keeps the minted id in memory, warns, and carries on when saving it is rejected", async () => {
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) });
    vi.stubGlobal("fetch", fetchMock);
    const context = testContext({}, async () => {
      throw new Error("store is locked");
    });

    const session = await adapter.createSession(context);
    await expect(session.data("a")).resolves.toEqual(OK);
    await expect(session.data("a")).resolves.toEqual(OK);

    expect(context.logger.warn).toHaveBeenCalledWith(expect.stringContaining("could not save"), expect.anything());
    // Minted once, then reused: the second call did not ask again.
    expect(seen.filter((s) => s.headers["lbinstanceid"] === undefined)).toHaveLength(1);
  });

  it("mints one instance for concurrent first calls", async () => {
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK), b: () => envelope(OK) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext());
    await Promise.all([session.data("a"), session.data("b")]);
    expect(seen.filter((s) => s.headers["lbinstanceid"] === undefined)).toHaveLength(1);
  });

  it("reuses a stored instance id without asking for one", async () => {
    const stored = "11111111-2222-4333-8444-555555555555";
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) }, { knownInstances: [stored] });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ instanceId: stored }));
    await session.data("a");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers["lbinstanceid"]).toBe(stored);
  });

  it("ignores a stored value that is not a UUID instead of sending it", async () => {
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ instanceId: "garbage" }));
    await session.data("a");
    expect(seen.map((s) => s.headers["lbinstanceid"])).not.toContain("garbage");
  });

  it("takes a new instance, once, when the API says the one it has is unknown (417)", async () => {
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) }); // the stored id is not known to it
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ instanceId: "11111111-2222-4333-8444-555555555555" }));
    await expect(session.data("a")).resolves.toEqual(OK);
    expect(seen.map((s) => s.path)).toEqual(["a", "getProvinces", "a"]); // refused, minted, answered
  });

  it("gives up with upstream_unavailable when a freshly minted instance is refused too", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      return headers["lbinstanceid"] === undefined
        ? new Response(JSON.stringify({ Statuscode: 200, lbinstanceid: "00000000-0000-4000-8000-000000000009" }))
        : new Response(envelope(undefined, 417), { status: 417 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext());
    await expect(session.data("a")).rejects.toMatchObject({ code: "upstream_unavailable" });
  });

  it("reports upstream_changed when the API hands out something that is not an instance id", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ Statuscode: 200, lbinstanceid: "nope" }))));
    const session = await adapter.createSession(testContext());
    await expect(session.data("a")).rejects.toMatchObject({ code: "upstream_changed" });
  });
});

describe("the headers", () => {
  it("sends the app's uuid and an honest User-Agent, and neither a token nor an Origin on an anonymous call", async () => {
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await session.data("a");

    const headers = seen.at(-1)?.headers ?? {};
    expect(headers["uuid"]).toBe(APP_UUID);
    expect(headers["user-agent"]).toMatch(/^pontix-lupa/);
    expect(headers["accept"]).toBe("application/json");
    for (const name of ["token", "origin", "cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("sends the cleaned token only on a call that asks for it", async () => {
    const token = fakeToken();
    const { fetchMock, seen } = fakeApi({ a: () => envelope(OK) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ token: `token: ${token}` }));
    await session.authedData("a");
    expect(seen.at(-1)?.headers["token"]).toBe(token);
  });
});

describe("the token", () => {
  it("says what to do when no token is stored, and sends nothing", async () => {
    const { fetchMock } = fakeApi({});
    vi.stubGlobal("fetch", fetchMock);
    const persist = vi.fn(async () => undefined);

    const session = await adapter.createSession(testContext({}, persist));
    await expect(session.authedData("getTickets")).rejects.toMatchObject({
      code: "auth_required",
      message: expect.stringContaining("PONTIX_LUPA_TOKEN"),
    });
    // Not even the handshake: no instance id is minted or saved for a call that cannot be made.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(() => session.card()).toThrowError(expect.objectContaining({ code: "auth_required" }));
  });

  it("reads the card from the stored token", async () => {
    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    expect(session.card()).toBe(CARD);
  });

  it("refuses a malformed stored token as invalid_input", async () => {
    const session = await adapter.createSession(testContext({ token: "not-a-token" }));
    expect(() => session.card()).toThrowError(expect.objectContaining({ code: "invalid_input" }));
  });

  it.each([401, 403])("tells the owner to capture the token again when the API answers HTTP %i", async (status) => {
    const { fetchMock } = fakeApi({ getTickets: () => new Response(envelope(undefined, status), { status }) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(session.authedData("getTickets")).rejects.toMatchObject({
      code: "auth_required",
      message: expect.stringContaining("Capture the `token` header"),
    });
  });

  it("does the same when the 401 is only in the envelope", async () => {
    const { fetchMock } = fakeApi({ getTickets: () => envelope(undefined, 401) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext({ token: fakeToken() }));
    await expect(session.authedData("getTickets")).rejects.toMatchObject({ code: "auth_required" });
  });
});

describe("unwrapEnvelope", () => {
  it("returns `data`, and nothing for an answer without it", () => {
    expect(unwrapEnvelope({ Statuscode: 200, data: [1] }, false)).toEqual([1]);
    expect(unwrapEnvelope({ Statuscode: 200 }, false)).toBeUndefined();
  });

  it("maps another status to upstream, keeping the status", () => {
    expect(() => unwrapEnvelope({ Statuscode: 500, Statustext: "boom" }, false)).toThrowError(
      expect.objectContaining({ code: "upstream_unavailable", upstreamStatus: 500 }),
    );
    // Anonymous, a 401 is not the owner's token.
    expect(() => unwrapEnvelope({ Statuscode: 401 }, false)).toThrowError(expect.objectContaining({ code: "upstream_unavailable" }));
  });

  it.each([["a string", "x"], ["a list", []], ["no status", { data: [] }], ["a text status", { Statuscode: "200" }]])(
    "reports a changed shape for %s",
    (_name, body) => {
      expect(() => unwrapEnvelope(body, false)).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    },
  );
});

describe("healthcheck", () => {
  it("is anonymous, so a missing token never keeps the connector from starting", async () => {
    const { fetchMock, seen } = fakeApi({ getProvinces: () => envelope([]) });
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(testContext());
    await session.healthcheck();
    expect(seen.at(-1)?.path).toBe("getProvinces");
    expect(seen.at(-1)?.headers).not.toHaveProperty("token");
  });
});
