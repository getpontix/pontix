import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GTFS_FIXTURE } from "./__fixtures__/gtfs.js";
import { makeZip } from "./__fixtures__/zip.js";
import adapter from "./index.js";
import { FEED_TTL_MS, STALE_RETRY_MS, TIMETABLE_TTL_MS } from "./session.js";
import { MAX_ARCHIVE_BYTES } from "./timetable.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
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

  it("cancels the body in the health check instead of reading it", async () => {
    const cancel = vi.fn();
    const pull = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull, cancel });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    const session = await adapter.createSession(context());
    await session.healthcheck();
    expect(cancel).toHaveBeenCalledOnce();
    // The stream may be pulled once to fill its queue, but nothing was consumed to the end.
    expect(pull.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("refuses an archive that declares a size past the cap, without reading it", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const headers = { "content-length": String(MAX_ARCHIVE_BYTES + 1) };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200, headers })));
    const session = await adapter.createSession(context());
    await expect(session.timetable()).rejects.toMatchObject({ code: "upstream_changed", message: /declared as/ });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("aborts an archive that streams past the cap with no declared size", async () => {
    const chunk = new Uint8Array(8 * 1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(chunk);
        if (sent > 20) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    const session = await adapter.createSession(context());
    await expect(session.timetable()).rejects.toMatchObject({ code: "upstream_changed", message: /longer than the cap/ });
    expect(cancelled).toBe(true);
    // 30 MiB cap / 8 MiB chunks: it stops after about four chunks, not twenty.
    expect(sent).toBeLessThan(10);
  });

  it("while serving the previous timetable, asks Renfe again at most once per backoff", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(archive(), { status: 200 }))
      .mockImplementation(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    const original = await session.timetable();
    vi.advanceTimersByTime(TIMETABLE_TTL_MS + 1000);

    expect(await session.timetable()).toBe(original);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await session.timetable()).toBe(original);
    vi.advanceTimersByTime(STALE_RETRY_MS - 5000);
    expect(await session.timetable()).toBe(original);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(6000);
    expect(await session.timetable()).toBe(original);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("the session's real-time feeds", () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it("reads the feed from Renfe's real-time host and shares one request between concurrent callers", async () => {
    const fetchMock = vi.fn(async (_url: string) => json({ header: {}, entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await Promise.all([session.feed("alerts"), session.feed("alerts")]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://gtfsrt.renfe.com/alerts.json");
  });

  it("keeps a feed for half a minute, per feed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_url: string) => json({ header: {}, entity: [] }));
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

  it("does not cache a document that is not a feed, so the next call asks again", async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(json({ unrelated: true }))
      .mockResolvedValue(json({ header: {}, entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await expect(session.feed("alerts")).rejects.toMatchObject({ code: "upstream_changed" });
    await expect(session.feed("alerts")).resolves.toEqual({ header: {}, entity: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not remember a failure, and reports a non-JSON answer as upstream_changed", async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(new Response("<html>oops</html>", { status: 200 }))
      .mockResolvedValue(json({ header: {}, entity: [] }));
    vi.stubGlobal("fetch", fetchMock);

    const session = await adapter.createSession(context());
    await expect(session.feed("alerts")).rejects.toMatchObject({ code: "upstream_changed" });
    await expect(session.feed("alerts")).resolves.toEqual({ header: {}, entity: [] });
  });
});

describe("the manifest", () => {
  it("is labelled by its least stable source (the sales site), in Spain, with no credentials and only reads", () => {
    expect(adapter.id).toBe("renfe");
    expect(adapter.sourceKind).toBe("private_api");
    expect(adapter.category).toBe("transport");
    expect(adapter.country).toBe("ES");
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.oauth).toBeUndefined();
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
  });
});
