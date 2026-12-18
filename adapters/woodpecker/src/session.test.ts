import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";
import { MAX_ANSWER_BYTES } from "./session.js";
import { TOKEN } from "./__fixtures__/fake-session.js";
import lookup from "./__fixtures__/repo-lookup.json" with { type: "json" };

function context(serverUrl = "https://ci.example.test/"): AdapterContext {
  return {
    credentials: Object.freeze({ serverUrl, token: TOKEN }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
/** Quick retries: the shared client honours `Retry-After`, in seconds. */
const FAST = { "retry-after": "0.001" };

function stubFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init: RequestInit) => answer(url, init));
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the requests", () => {
  it("sends only GET requests, with the saved token as a bearer token, to the server it was given", async () => {
    const fetchMock = stubFetch(() => json({ login: "alice" }));
    const session = await adapter.createSession(context());
    await session.healthcheck();
    // The answer is not a repository, so the lookup rejects; what matters here is the request it sent.
    await expect((session as unknown as { repo(name: string): Promise<unknown> }).repo("acme/api")).rejects.toMatchObject({ code: "upstream_changed" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [lookupUrl, lookupInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(lookupUrl).toBe("https://ci.example.test/api/repos/lookup/acme/api");
    expect(lookupInit.method).toBe("GET");
    expect(lookupInit.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
    for (const [url, init] of fetchMock.mock.calls) {
      expect(new URL(url).origin).toBe("https://ci.example.test");
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, accept: "application/json" });
    }
  });

  it("checks the sign-in against /api/user", async () => {
    const fetchMock = stubFetch(() => json({ login: "alice" }));
    const session = await adapter.createSession(context());
    await session.healthcheck();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://ci.example.test/api/user");
  });

  it("keeps the sub-path of a server that is not at the root of its host", async () => {
    const fetchMock = stubFetch(() => json(lookup));
    const session = (await adapter.createSession(context("https://example.test/ci/"))) as unknown as { repo(name: string): Promise<{ id: number; fullName: string }>; serverUrl: string };
    await session.repo("acme/api");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://example.test/ci/api/repos/lookup/acme/api");
    expect(session.serverUrl).toBe("https://example.test/ci/");
  });

  it("looks a repository up by its full name and keeps only its id and name", async () => {
    stubFetch(() => json(lookup));
    const session = (await adapter.createSession(context())) as unknown as { repo(name: string): Promise<unknown> };
    expect(await session.repo("acme/api")).toEqual({ id: 12, fullName: "acme/api" });
  });

  it.each([{ id: 0 }, { id: -1 }, { id: 2.5 }, { id: "x" }, {}])("refuses a lookup answer whose id is %j, so no address is built from it", async (id) => {
    stubFetch(() => json({ ...id, full_name: "acme/api" }));
    const session = (await adapter.createSession(context())) as unknown as { repo(name: string): Promise<unknown> };
    await expect(session.repo("acme/api")).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it.each(["acme", "a/b/c", "../etc/passwd", "acme/..", "./api", "acme/api?x=1", "acme/api#x", "ac me/api", "acme\\api", "acme/%2e%2e", "/acme/api", "acme/api/", ""])(
    "refuses the repository name %j before any request",
    async (name) => {
      const fetchMock = stubFetch(() => json(lookup));
      const session = (await adapter.createSession(context())) as unknown as { repo(name: string): Promise<unknown> };
      await expect(session.repo(name)).rejects.toMatchObject({ code: "invalid_input" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("the restart request", () => {
  type Poster = { post(path: string, options: { what: string; notFound?: string; forbidden?: string }): Promise<unknown> };
  const options = { what: "restarting pipeline 41 of acme/api", forbidden: "no push permission on acme/api", notFound: "no pipeline 41" };

  it("is one POST to the pipeline's path with no query string, no body and the saved token", async () => {
    const fetchMock = stubFetch(() => json({ number: 42 }));
    const session = (await adapter.createSession(context("https://example.test/ci/"))) as unknown as Poster;
    expect(await session.post("/repos/12/pipelines/41", options)).toEqual({ number: 42 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://example.test/ci/api/repos/12/pipelines/41");
    expect(new URL(url).search).toBe("");
    expect(url).not.toMatch(/[?#]/);
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
  });

  it("answers 403 as no permission, naming the repository and never the token", async () => {
    const fetchMock = stubFetch(() => new Response("", { status: 403 }));
    const session = (await adapter.createSession(context())) as unknown as Poster;
    const error = (await session.post("/repos/12/pipelines/41", options).then(() => undefined, (caught: unknown) => caught)) as { code: string; message: string; upstreamStatus?: number };
    expect(error).toMatchObject({ code: "auth_failed", upstreamStatus: 403 });
    expect(error.message).toBe("no push permission on acme/api");
    expect(error.message).not.toContain(TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 404 as not found, once", async () => {
    const fetchMock = stubFetch(() => new Response("", { status: 404 }));
    const session = (await adapter.createSession(context())) as unknown as Poster;
    await expect(session.post("/repos/12/pipelines/41", options)).rejects.toMatchObject({ code: "invalid_input", message: "no pipeline 41", upstreamStatus: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 401 as signed out, with the sign-in hint", async () => {
    stubFetch(() => new Response("", { status: 401 }));
    const session = (await adapter.createSession(context())) as unknown as Poster;
    await expect(session.post("/repos/12/pipelines/41", options)).rejects.toMatchObject({ code: "auth_required", message: expect.stringMatching(/pontix login woodpecker/) });
  });

  it("never sends a restart twice after a server error that may have come after it acted", async () => {
    const fetchMock = stubFetch(() => new Response("", { status: 503, headers: FAST }));
    const session = (await adapter.createSession(context())) as unknown as Poster;
    await expect(session.post("/repos/12/pipelines/41", options)).rejects.toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not send it twice after a connection failure either", async () => {
    const fetchMock = stubFetch(() => Promise.reject(new TypeError("fetch failed")));
    const session = (await adapter.createSession(context())) as unknown as Poster;
    await expect(session.post("/repos/12/pipelines/41", options)).rejects.toMatchObject({ code: expect.stringMatching(/upstream_unavailable|outcome_unknown/) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("what the server can answer", () => {
  async function failure(response: () => Response, calls = 1) {
    const fetchMock = stubFetch(response);
    const session = await adapter.createSession(context());
    const error = await session.healthcheck().then(
      () => undefined,
      (caught: unknown) => caught as { code: string; message: string; upstreamStatus?: number },
    );
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    return error;
  }

  it("answers 401 as signed out, once, and tells the person how to sign in again", async () => {
    const error = await failure(() => new Response("", { status: 401 }));
    expect(error).toMatchObject({ code: "auth_required", upstreamStatus: 401 });
    expect(error?.message).toMatch(/pontix login woodpecker/);
    expect(error?.message).not.toContain(TOKEN);
  });

  it("answers 403 as a refused account, once", async () => {
    expect(await failure(() => new Response("", { status: 403 }))).toMatchObject({ code: "auth_failed", upstreamStatus: 403 });
  });

  it("answers 404 as something that is not there or not visible, once", async () => {
    const error = await failure(() => new Response("", { status: 404 }));
    expect(error).toMatchObject({ code: "invalid_input", upstreamStatus: 404 });
    expect(error?.message).toMatch(/does not exist, or this account cannot see it/);
  });

  it("answers 400 as a malformed request, once", async () => {
    expect(await failure(() => new Response("bad", { status: 400 }))).toMatchObject({ code: "invalid_input" });
  });

  it("answers 429 as rate limited, after the shared client's retries", async () => {
    expect(await failure(() => new Response("", { status: 429, headers: FAST }), 3)).toMatchObject({ code: "rate_limited" });
  });

  it.each([500, 502, 503, 504])("answers %i as the upstream being unavailable, after the shared client's retries", async (status) => {
    expect(await failure(() => new Response("", { status, headers: FAST }), 3)).toMatchObject({ code: "upstream_unavailable", upstreamStatus: status });
  });

  it("says the server is unreachable when the connection fails, without echoing the address", async () => {
    const fetchMock = stubFetch(() => Promise.reject(new TypeError("fetch failed")));
    const session = await adapter.createSession(context());
    const error = (await session.healthcheck().then(() => undefined, (caught: unknown) => caught)) as { code: string; message: string };
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message).not.toContain("ci.example.test");
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
  }, 10_000);
});

describe("an answer that is not the API", () => {
  it("treats the web UI's HTML page, served with a 200 for any unknown path, as an error and never as empty data", async () => {
    stubFetch(() => new Response("<!doctype html><html><head><title>Woodpecker</title></head><body>SECRET-PAGE</body></html>", { status: 200, headers: { "content-type": "text/html" } }));
    const session = await adapter.createSession(context());
    const error = (await session.healthcheck().then(() => undefined, (caught: unknown) => caught)) as { code: string; message: string };
    expect(error.code).toBe("upstream_changed");
    expect(error.message).toMatch(/not a Woodpecker server|sub-path/);
    expect(error.message).not.toContain("SECRET-PAGE");
  });

  it("treats an empty body and plain text the same way", async () => {
    for (const body of ["", "OK"]) {
      stubFetch(() => new Response(body, { status: 200 }));
      const session = await adapter.createSession(context());
      await expect(session.healthcheck()).rejects.toMatchObject({ code: "upstream_changed" });
    }
  });

  it("refuses an answer that declares more than the limit, without reading it", async () => {
    const cancel = vi.fn(async () => undefined);
    const body = new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(10)), cancel });
    stubFetch(() => new Response(body, { status: 200, headers: { "content-length": String(MAX_ANSWER_BYTES + 1) } }));
    const session = await adapter.createSession(context());
    await expect(session.healthcheck()).rejects.toMatchObject({ code: "upstream_unavailable", message: expect.stringMatching(/larger than/) });
    expect(cancel).toHaveBeenCalled();
  });

  it("maps a connection reset while the body streams to a typed error naming the call, not the address", async () => {
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (sent) controller.error(new TypeError("terminated"));
        else {
          sent = true;
          controller.enqueue(new TextEncoder().encode('{"login":'));
        }
      },
    });
    stubFetch(() => new Response(body, { status: 200 }));
    const session = await adapter.createSession(context());
    const error = (await session.healthcheck().then(() => undefined, (caught: unknown) => caught)) as { code: string; message: string; adapterId: string };
    expect(error).toMatchObject({ code: "upstream_unavailable", adapterId: "woodpecker" });
    expect(error.message).toMatch(/while checking the sign-in/);
    expect(error.message).not.toContain("ci.example.test");
  });

  it("stops reading an endless stream that declares no size", async () => {
    const cancel = vi.fn(async () => undefined);
    let sent = 0;
    const body = new ReadableStream({
      pull(controller) {
        sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel,
    });
    stubFetch(() => new Response(body, { status: 200 }));
    const session = await adapter.createSession(context());
    await expect(session.healthcheck()).rejects.toMatchObject({ message: expect.stringMatching(/larger than/) });
    expect(cancel).toHaveBeenCalled();
    expect(sent).toBeLessThanOrEqual(MAX_ANSWER_BYTES + 4 * 1024 * 1024);
  });
});
