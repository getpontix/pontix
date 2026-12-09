import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GTFS_FIXTURE } from "./__fixtures__/gtfs.js";
import { makeZip } from "./__fixtures__/zip.js";
import adapter from "./index.js";
import { FEED_TTL_MS, TIMETABLE_TTL_MS } from "./session.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function archive(overrides: Record<string, string | undefined> = {}): Uint8Array {
  const files = { ...GTFS_FIXTURE, ...overrides } as Record<string, string | undefined>;
  const entries = Object.entries(files).flatMap(([name, content]) =>
    content === undefined ? [] : [{ name: `${name}.txt`, content }],
  );
  return new Uint8Array(makeZip(entries));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the session's timetable", () => {
  it("downloads the archive once for concurrent callers, anonymously, and then serves it from memory", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(archive(), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    const [first, second] = await Promise.all([session.timetable(), session.timetable()]);
    const third = await session.timetable();

    expect(first).toBe(second);
    expect(third).toBe(first);
    expect(first.stops.size).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip");
    const headers = init.headers as Record<string, string>;
    for (const name of ["cookie", "authorization"]) expect(headers).not.toHaveProperty(name);
  });

  it("downloads again once the day is over", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_url: string) => new Response(archive(), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await session.timetable();
    vi.advanceTimersByTime(TIMETABLE_TTL_MS - 1000);
    await session.timetable();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2000);
    await session.timetable();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves the previous timetable when the refresh fails, and fails when there never was one", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(archive(), { status: 200 }))
      .mockResolvedValue(new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    const original = await session.timetable();
    vi.advanceTimersByTime(TIMETABLE_TTL_MS + 1000);
    expect(await session.timetable()).toBe(original);

    const cold = await adapter.createSession(context());
    await expect(cold.timetable()).rejects.toMatchObject({ code: "upstream_unavailable" });
  });

  it("reports an archive without stop_times as upstream_changed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(archive({ stop_times: undefined }), { status: 200 })),
    );
    const session = await adapter.createSession(context());
    await expect(session.timetable()).rejects.toMatchObject({ code: "upstream_changed", message: /stop_times/ });
  });

  it("reports something that is not a ZIP as upstream_changed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>maintenance, please come back later</html>", { status: 200 })),
    );
    const session = await adapter.createSession(context());
    await expect(session.timetable()).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("checks the file is there without downloading it", async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(archive(), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const session = await adapter.createSession(context());
    await session.healthcheck();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("the session's real-time feeds", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("reads the feed from Renfe's real-time host and shares one request between concurrent callers", async () => {
    const fetchMock = vi.fn(async (_url: string) => json({ entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await Promise.all([session.feed("alerts"), session.feed("alerts")]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://gtfsrt.renfe.com/alerts.json");
  });

  it("keeps a feed for half a minute, per feed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_url: string) => json({ entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await session.feed("trip_updates_LD");
    await session.feed("vehicle_positions");
    vi.advanceTimersByTime(FEED_TTL_MS - 1000);
    await session.feed("trip_updates_LD");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(2000);
    await session.feed("trip_updates_LD");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "https://gtfsrt.renfe.com/trip_updates_LD.json",
      "https://gtfsrt.renfe.com/vehicle_positions.json",
      "https://gtfsrt.renfe.com/trip_updates_LD.json",
    ]);
  });

  it("does not remember a failure, and reports a non-JSON answer as upstream_changed", async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response("<html>oops</html>", { status: 200 }))
      .mockResolvedValue(json({ entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await expect(session.feed("alerts")).rejects.toMatchObject({ code: "upstream_changed" });
    await expect(session.feed("alerts")).resolves.toEqual({ entity: [] });
  });
});

describe("the manifest", () => {
  it("is open data from the operator, in Spain, with no credentials and only reads", () => {
    expect(adapter.id).toBe("renfe");
    expect(adapter.sourceKind).toBe("official_api");
    expect(adapter.category).toBe("transport");
    expect(adapter.country).toBe("ES");
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.oauth).toBeUndefined();
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
  });
});
