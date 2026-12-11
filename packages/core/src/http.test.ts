import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthSession, bearer, type AuthFlow } from "./auth.js";
import { PontixError } from "./errors.js";
import { HttpClient } from "./http.js";
import { RateLimiter } from "./rate-limit.js";
import type { AdapterContext } from "./adapter.js";

function context(): AdapterContext {
  return {
    credentials: Object.freeze({}),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function client(options: { auth?: AuthSession<unknown>; maxRetries?: number } = {}): HttpClient {
  return new HttpClient({
    baseUrl: "https://api.example.test",
    adapterId: "fake",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    defaultHeaders: { accept: "application/json" },
    maxRetries: options.maxRetries ?? 1,
    ...(options.auth === undefined ? {} : { auth: options.auth }),
  });
}

/** A session that hands out a new token every time it authenticates. */
function rollingSession(): AuthSession<string> & { flow: AuthFlow<string> } {
  let issued = 0;
  const flow: AuthFlow<string> = {
    async login() {
      issued += 1;
      return { token: `token-${issued}` };
    },
    authorize: bearer,
  };
  const session = new AuthSession(flow, context(), "fake");
  return Object.assign(session, { flow });
}

function stubFetch(...responses: Array<Response | (() => Response)>): ReturnType<typeof vi.fn> {
  const queue = [...responses];
  const fetchMock = vi.fn(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("fetch called more times than the test expected");
    return typeof next === "function" ? next() : next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const ok = (): Response => new Response(JSON.stringify({ ok: true }), { status: 200 });
const status = (code: number): Response => new Response("", { status: code });

function headersOf(fetchMock: ReturnType<typeof vi.fn>, call: number): Record<string, string> {
  const init = fetchMock.mock.calls[call]?.[1] as RequestInit | undefined;
  return (init?.headers ?? {}) as Record<string, string>;
}

function bodyOf(fetchMock: ReturnType<typeof vi.fn>, call: number): unknown {
  return (fetchMock.mock.calls[call]?.[1] as RequestInit | undefined)?.body;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("HttpClient without an auth session", () => {
  it("sends no auth headers and reports a rejection as auth_failed", async () => {
    const fetchMock = stubFetch(status(401));

    await expect(client().request("/orders")).rejects.toMatchObject({ code: "auth_failed" });
    // No retry: without a session there is no token to refresh, so trying
    // again would just be a second rejection.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(headersOf(fetchMock, 0)["authorization"]).toBeUndefined();
  });

  it("declares a JSON content type only when it sends a body", async () => {
    const fetchMock = stubFetch(ok(), ok());

    await client().request("/cart", { method: "POST", body: { quantity: 1 } });
    await client().request("/orders");

    expect(headersOf(fetchMock, 0)["content-type"]).toBe("application/json");
    expect(headersOf(fetchMock, 1)["content-type"]).toBeUndefined();
  });

  it("sends a PUT with a JSON body and accepts an empty 204", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));

    const response = await client().request("/items/1/favorite", { method: "PUT", body: { favorited: true } });

    expect(response.status).toBe(204);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe("PUT");
    expect(bodyOf(fetchMock, 0)).toBe(`{"favorited":true}`);
  });

  it("encodes an object body as JSON", async () => {
    const fetchMock = stubFetch(ok());

    await client().request("/cart", { method: "POST", body: { quantity: 1 } });

    expect(bodyOf(fetchMock, 0)).toBe(`{"quantity":1}`);
  });

  it("sends a string body exactly as the caller wrote it", async () => {
    // A form login is not JSON, and encoding one is the caller's job: the
    // service decides the shape. Stringifying it here would quote the whole
    // thing — `"a=1&b=2"` — and every such login would fail on a body the
    // adapter never wrote.
    const fetchMock = stubFetch(ok());

    await client().request("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "username=someone%40example.test&password=hunter2",
    });

    expect(bodyOf(fetchMock, 0)).toBe("username=someone%40example.test&password=hunter2");
    expect(headersOf(fetchMock, 0)["content-type"]).toBe("application/x-www-form-urlencoded");
  });

  it("leaves the content type of a string body to the caller", async () => {
    // This client defaults nothing for an encoded body. What reaches the wire
    // for a header-less string is `text/plain;charset=UTF-8`, which fetch puts
    // there, not this client — so the assertion below is about what is not
    // claimed here, and a caller sending a form still has to say so.
    const fetchMock = stubFetch(ok());

    await client().request("/login", { method: "POST", body: "username=a&password=b" });

    expect(headersOf(fetchMock, 0)["content-type"]).toBeUndefined();
  });
});

describe("HttpClient with an auth session", () => {
  it("attaches the session's headers to every request", async () => {
    const fetchMock = stubFetch(ok(), ok());
    const auth = rollingSession();

    await client({ auth }).request("/customer");
    await client({ auth }).request("/orders");

    expect(headersOf(fetchMock, 0)["authorization"]).toBe("Bearer token-1");
    expect(headersOf(fetchMock, 1)["authorization"]).toBe("Bearer token-1");
  });

  it("re-authenticates once and retries when the upstream rejects the token", async () => {
    const fetchMock = stubFetch(status(401), ok());
    const auth = rollingSession();

    const response = await client({ auth }).request("/orders");

    expect(response.status).toBe(200);
    expect(headersOf(fetchMock, 0)["authorization"]).toBe("Bearer token-1");
    // The point of the whole seam: the retry carries a *different* token.
    expect(headersOf(fetchMock, 1)["authorization"]).toBe("Bearer token-2");
  });

  it("escalates to auth_required when a freshly issued token is rejected too", async () => {
    const fetchMock = stubFetch(status(401), status(401));
    const auth = rollingSession();

    // Staleness was never the problem, so this is the operator's to fix and
    // must not read as a transient failure the model should retry.
    await expect(client({ auth }).request("/orders")).rejects.toMatchObject({
      code: "auth_required",
      adapterId: "fake",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats a 403 as a rejected token, not as a dead upstream", async () => {
    stubFetch(status(403), ok());
    const auth = rollingSession();

    await expect(client({ auth }).request("/orders")).resolves.toMatchObject({ status: 200 });
  });

  it("keeps the flaky-upstream budget separate from the re-authentication attempt", async () => {
    vi.useFakeTimers();
    // A 503 storm must not consume the one attempt an expired token is owed.
    const fetchMock = stubFetch(status(503), status(401), ok());
    const auth = rollingSession();

    const pending = client({ auth, maxRetries: 1 }).request("/orders");
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(headersOf(fetchMock, 2)["authorization"]).toBe("Bearer token-2");
  });

  it("surfaces a login rejection during recovery as auth_required", async () => {
    stubFetch(status(401));
    const auth = new AuthSession<string>(
      {
        async login() {
          throw new PontixError("auth_failed", "credentials no longer valid");
        },
        authorize: bearer,
      },
      context(),
      "fake",
    );

    await expect(client({ auth }).request("/orders")).rejects.toMatchObject({
      code: "auth_required",
    });
  });

  it("lets an explicit header win over the session's", async () => {
    const fetchMock = stubFetch(ok());
    const auth = rollingSession();

    await client({ auth }).request("/orders", { headers: { authorization: "Bearer override" } });

    expect(headersOf(fetchMock, 0)["authorization"]).toBe("Bearer override");
  });
});

describe("HttpClient status reporting", () => {
  it.each([
    [400, "upstream_unavailable"],
    [404, "upstream_unavailable"],
    [429, "rate_limited"],
  ])("puts a %i on the error as a number, not only in its message", async (code, expected) => {
    stubFetch(status(code));

    await expect(client({ maxRetries: 0 }).request("/orders")).rejects.toMatchObject({
      code: expected,
      upstreamStatus: code,
    });
  });

  it("puts the status on a rejected credential too, so the field means one thing", async () => {
    stubFetch(status(401));

    await expect(client().request("/orders")).rejects.toMatchObject({
      code: "auth_failed",
      upstreamStatus: 401,
    });
  });

  it("leaves it unset on an error that never had a response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const failure = await client({ maxRetries: 0 })
      .request("/orders")
      .then(
        () => undefined,
        (error: unknown) => error as PontixError,
      );

    expect(failure).toMatchObject({ code: "upstream_unavailable" });
    expect(failure?.upstreamStatus).toBeUndefined();
  });
});

describe("HttpClient rate-limit signalling", () => {
  const throttled = (retryAfter: string): Response =>
    new Response("", { status: 429, headers: { "retry-after": retryAfter } });

  it("carries the upstream's Retry-After through on the error it raises", async () => {
    stubFetch(throttled("2"));

    // retryAfterMs exists precisely to carry this, and nothing populated it.
    await expect(client({ maxRetries: 0 }).request("/orders")).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterMs: 2_000,
    });
  });

  it("waits as long as the upstream asked instead of its own backoff", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(throttled("2"), ok());

    const pending = client({ maxRetries: 1 }).request("/orders");
    await vi.advanceTimersByTimeAsync(600); // past the 500ms guess
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_500);
    await expect(pending).resolves.toMatchObject({ status: 200 });
  });

  it("ignores an unusable Retry-After rather than stalling on NaN", async () => {
    vi.useFakeTimers();
    stubFetch(throttled("next tuesday"), ok());

    const pending = client({ maxRetries: 1 }).request("/orders");
    await vi.advanceTimersByTimeAsync(600);

    await expect(pending).resolves.toMatchObject({ status: 200 });
  });
});

describe("HttpClient URL building", () => {
  async function urlFor(baseUrl: string, path: string, query?: Record<string, string>): Promise<string> {
    const fetchMock = stubFetch(ok());
    await new HttpClient({
      baseUrl,
      adapterId: "fake",
      limiter: new RateLimiter(600),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }).request(path, query === undefined ? {} : { query });
    return String(fetchMock.mock.calls[0]?.[0]);
  }

  it("keeps a path prefix in the base url", async () => {
    // Mercadona is served from https://tienda.mercadona.es/api — a bare
    // `new URL(path, base)` drops the `/api` and every request 404s silently.
    await expect(urlFor("https://tienda.mercadona.es/api", "/customers/1/")).resolves.toBe(
      "https://tienda.mercadona.es/api/customers/1/",
    );
  });

  it("resolves the same way whether either side carries a slash", async () => {
    const expected = "https://host.test/api/v1/orders/";
    for (const [base, path] of [
      ["https://host.test/api", "/v1/orders/"],
      ["https://host.test/api", "v1/orders/"],
      ["https://host.test/api/", "/v1/orders/"],
      ["https://host.test/api/", "v1/orders/"],
    ] as const) {
      await expect(urlFor(base, path)).resolves.toBe(expected);
    }
  });

  it("appends query parameters and drops the undefined ones", async () => {
    await expect(
      urlFor("https://host.test/api", "/orders/", { page: "2" }),
    ).resolves.toBe("https://host.test/api/orders/?page=2");
  });
});

describe("HttpClient deciding whether to repeat a request", () => {
  const write = { method: "POST", body: { summary: "Dentist" } } as const;

  /** Runs a request to completion under fake timers, settled either way. */
  async function settle(pending: Promise<unknown>): Promise<unknown> {
    const outcome = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    return await outcome;
  }

  it.each([500, 502, 503, 504])("sends a POST answered %i once, because it may have been processed", async (code) => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(code), status(code), status(code));

    const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The request was sent once and not repeated, so whether the upstream acted
    // is not known. Reporting it as plain `upstream_unavailable` would let the
    // caller send it again and recreate the duplicate one layer up.
    expect(failure).toMatchObject({ code: "outcome_unknown", upstreamStatus: code });
  });

  it.each([400, 404])(
    "sends a POST answered %i once and keeps upstream_unavailable, because the upstream answered and refused",
    async (code) => {
      vi.useFakeTimers();
      const fetchMock = stubFetch(status(code), status(code), status(code));

      const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: "upstream_unavailable", upstreamStatus: code });
    },
  );

  it.each([400, 404])(
    "sends a GET answered %i once too, because a refusal does not change by asking again",
    async (code) => {
      vi.useFakeTimers();
      const fetchMock = stubFetch(status(code), status(code), status(code));

      // Not a write concern, and the reason it is pinned here: the decision to
      // stop is made inside the `try` of `#sendWithRetries`, and for a long
      // time its `catch` could not tell that decision from a dropped
      // connection and sent the request again. A 404 is not more true the
      // third time.
      const failure = await settle(client({ maxRetries: 2 }).request("/events"));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: "upstream_unavailable", upstreamStatus: code });
    },
  );

  it("keeps rate_limited for a POST that exhausts its 429s, because the upstream said it did not act", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(429), status(429), status(429));

    const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

    expect(failure).toMatchObject({ code: "rate_limited" });
    // The count, not only the code: a 429 is the one status a write repeats,
    // and a regression that stopped repeating it would still match the code.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403])("keeps auth_failed for a POST answered %i, because credentials are refused before processing", async (code) => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(code));

    const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

    expect(failure).toMatchObject({ code: "auth_failed" });
    // Without this a regression could resend the write and still match the code.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps upstream_unavailable for a request declared safe to repeat that exhausts its retries", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), status(503), status(503));

    const failure = await settle(client({ maxRetries: 2 }).request("/events", { ...write, safeToRepeat: true }));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(failure).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
  });

  it("keeps upstream_unavailable for a GET that exhausts its retries", async () => {
    vi.useFakeTimers();
    stubFetch(status(503), status(503), status(503));

    const failure = await settle(client({ maxRetries: 2 }).request("/events"));

    expect(failure).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });
  });

  it("still retries a GET answered 503", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), status(503), ok());

    const pending = client({ maxRetries: 2 }).request("/events");
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries a POST answered 429, because the upstream said it did not process it", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(429), status(429), ok());

    const pending = client({ maxRetries: 2 }).request("/events", write);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("raises rate_limited when a POST keeps being throttled", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(429), status(429), status(429));

    const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(failure).toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
  });

  it("sends a POST that throws once and reports outcome_unknown, because a timeout does not say whether it arrived", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);

    const failure = await settle(client({ maxRetries: 2 }).request("/events", write));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ code: "outcome_unknown" });
    expect((failure as PontixError).upstreamStatus).toBeUndefined();
  });

  describe("a PUT whose answer was lost", () => {
    const put = { method: "PUT", body: { favorited: true } } as const;

    /** Like `settle`, but long enough for the client's 15s timeout to fire on every attempt. */
    async function settleAfterTimeouts(pending: Promise<unknown>): Promise<unknown> {
      const outcome = pending.then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(60_000);
      return await outcome;
    }

    /** A fetch that never answers and rejects when the client's timeout aborts it. */
    function hangUntilAborted(): ReturnType<typeof vi.fn> {
      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("is not retried after a network error by default, and reports outcome_unknown", async () => {
      vi.useFakeTimers();
      const fetchMock = vi.fn(async () => {
        throw new TypeError("fetch failed");
      });
      vi.stubGlobal("fetch", fetchMock);

      const failure = await settle(client({ maxRetries: 2 }).request("/items/1/favorite", put));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: "outcome_unknown" });
    });

    it("is not retried after a timeout by default, and reports outcome_unknown", async () => {
      vi.useFakeTimers();
      const fetchMock = hangUntilAborted();

      const failure = await settleAfterTimeouts(client({ maxRetries: 2 }).request("/items/1/favorite", put));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(failure).toMatchObject({ code: "outcome_unknown" });
    });

    it("is retried after a network error when the call passes safeToRepeat: true", async () => {
      vi.useFakeTimers();
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);

      const pending = client({ maxRetries: 2 }).request("/items/1/favorite", { ...put, safeToRepeat: true });
      await vi.advanceTimersByTimeAsync(10_000);

      await expect(pending).resolves.toMatchObject({ status: 204 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("is retried after a timeout when the call passes safeToRepeat: true, and gives up as upstream_unavailable", async () => {
      vi.useFakeTimers();
      const fetchMock = hangUntilAborted();

      const failure = await settleAfterTimeouts(
        client({ maxRetries: 2 }).request("/items/1/favorite", { ...put, safeToRepeat: true }),
      );

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(failure).toMatchObject({ code: "upstream_unavailable" });
    });
  });

  it("retries a GET that throws", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fetchMock);

    const pending = client({ maxRetries: 2 }).request("/events");
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("restores retrying for a POST that declares it safe to repeat", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), status(503), ok());

    const pending = client({ maxRetries: 2 }).request("/token", { ...write, safeToRepeat: true });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("aborts the request when the caller's signal fires, and does not retry it", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = settle(client({ maxRetries: 2 }).request("/token", { ...write, safeToRepeat: true, signal: controller.signal }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort();

    expect(await pending).toMatchObject({ code: "upstream_unavailable", message: expect.stringContaining("cancelled") });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not send a request whose signal is already aborted", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted === true) throw new DOMException("aborted", "AbortError");
      return ok();
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await settle(client({ maxRetries: 2 }).request("/events", { signal: controller.signal }))).toMatchObject({ code: "upstream_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("lets a GET declare itself unsafe to repeat", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), ok());

    const failure = await settle(client({ maxRetries: 2 }).request("/events", { safeToRepeat: false }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ code: "outcome_unknown", upstreamStatus: 503 });
  });

  it("sends a DELETE as a DELETE", async () => {
    const fetchMock = stubFetch(new Response(null, { status: 204 }));

    await expect(client().request("/events/abc", { method: "DELETE" })).resolves.toMatchObject({ status: 204 });

    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.method).toBe("DELETE");
  });

  it("sends a DELETE answered 503 once and reports outcome_unknown, because a repeat would meet 410 and misreport a delete that worked", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), status(503), status(503));

    const failure = await settle(client({ maxRetries: 2 }).request("/events/abc", { method: "DELETE" }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ code: "outcome_unknown", upstreamStatus: 503 });
  });

  it("lets a DELETE declare itself safe to repeat, since the per-request flag overrides the method", async () => {
    vi.useFakeTimers();
    const fetchMock = stubFetch(status(503), status(503), new Response(null, { status: 204 }));

    const pending = client({ maxRetries: 2 }).request("/events/abc", { method: "DELETE", safeToRepeat: true });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["GET", undefined, "upstream_unavailable"],
    // Even with nothing to repeat, a POST that was not safe to repeat still
    // does not know whether the upstream acted.
    ["POST", write, "outcome_unknown"],
  ] as const)("honours maxRetries 0 for a %s", async (method, options, code) => {
    const fetchMock = stubFetch(status(503));

    await expect(
      client({ maxRetries: 0 }).request("/events", { method, ...options }),
    ).rejects.toMatchObject({ code, upstreamStatus: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("re-sends a POST after a 401 with a fresh token, because a refusal means it was never processed", async () => {
    // Do not fold this into the rule above. A 401 or 403 is the upstream
    // refusing the credentials before it did anything, so sending the request
    // again duplicates nothing, and the re-authentication is not a retry.
    const fetchMock = stubFetch(status(401), ok());
    const auth = rollingSession();

    const response = await client({ auth, maxRetries: 0 }).request("/events", write);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headersOf(fetchMock, 1)["authorization"]).toBe("Bearer token-2");
  });
});

describe("the body of an error answer", () => {
  it("is kept, shortened, on the error, so an adapter can tell two failures with one status apart", async () => {
    stubFetch(new Response(`Bad credentials ${"x".repeat(500)}`, { status: 500 }));
    const error = (await client({ maxRetries: 0 }).request("/login").catch((e: unknown) => e)) as PontixError;
    expect(error).toMatchObject({ code: "upstream_unavailable", upstreamStatus: 500 });
    expect(error.upstreamBody?.startsWith("Bad credentials")).toBe(true);
    expect(error.upstreamBody).toHaveLength(200);
    expect(error.message).not.toContain("Bad credentials");
  });

  it("is absent when the answer had none", async () => {
    stubFetch(status(503));
    const error = (await client({ maxRetries: 0 }).request("/x").catch((e: unknown) => e)) as PontixError;
    expect(error.upstreamBody).toBeUndefined();
  });
});
