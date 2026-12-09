import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import adapter from "./index.js";

/**
 * The session is where the exchange meets core's lifecycle, so this is where
 * the claims that matter to an operator are pinned: the failure they will meet
 * is worded for them, it is said every time, and it is said without asking
 * Google again.
 */

const CREDENTIALS = {
  clientId: "client-id.apps.example.test",
  clientSecret: "client-secret-value",
  refreshToken: "refresh-token-value",
};

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ ...CREDENTIALS }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

const TOKEN = { access_token: "access-1", expires_in: 3599, scope: "s", token_type: "Bearer" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function stub(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => await handler(String(url), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The error a call ends in; a call that succeeds is a failed test, not a value to read. */
async function failureOf(attempt: Promise<unknown>): Promise<Error> {
  try {
    await attempt;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the call to fail");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the healthcheck", () => {
  it("exchanges the token first, then reads one page of events with it", async () => {
    const fetchMock = stub((url) =>
      url.startsWith("https://oauth2.googleapis.com/") ? json(TOKEN) : json({ items: [] }),
    );

    const session = await adapter.createSession(context());
    await session.healthcheck();

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1",
    ]);
    const headers = (fetchMock.mock.calls[1] as [string, RequestInit])[1].headers as Record<
      string,
      string
    >;
    expect(headers["authorization"]).toBe("Bearer access-1");
  });

  it("does not parse the response, so a shape change cannot keep the server from starting", async () => {
    stub((url) =>
      url.startsWith("https://oauth2.googleapis.com/")
        ? json(TOKEN)
        : new Response("<html>not json</html>", { status: 200 }),
    );

    const session = await adapter.createSession(context());

    await expect(session.healthcheck()).resolves.toBeUndefined();
  });

  it("reports a refused credential as one, without calling the calendar at all", async () => {
    const fetchMock = stub(() => json({ error: "invalid_grant" }, 400));

    const session = await adapter.createSession(context());

    await expect(session.healthcheck()).rejects.toMatchObject({ code: "auth_required" });
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url === "https://oauth2.googleapis.com/token")).toBe(true);
  });
});

describe("a refresh token Google refuses", () => {
  it("reaches the operator in its own words, not as core's generic rejection", async () => {
    stub(() => json({ error: "invalid_grant" }, 400));

    const session = await adapter.createSession(context());
    const failure = await failureOf(session.auth.token());

    expect(failure).toMatchObject({ code: "auth_required", adapterId: "gcal" });
    // Core words a rejected login as "the service rejected the credentials",
    // which sends someone to check a password that is fine.
    expect(failure.message).toContain("7 days");
    expect(failure.message).not.toContain("rejected the credentials");
  });

  it("is said again on every later call, and Google is not asked again", async () => {
    const fetchMock = stub(() => json({ error: "invalid_grant" }, 400));

    const session = await adapter.createSession(context());
    const first = await failureOf(session.auth.token());
    const afterFirst = fetchMock.mock.calls.length;
    const second = await failureOf(session.auth.token());
    const third = await failureOf(session.healthcheck());

    expect(second.message).toBe(first.message);
    expect(third.message).toBe(first.message);
    // A refused refresh token will not become valid by being sent again. Not
    // asserted as "once": core's `HttpClient` retries a 400 within one attempt,
    // so the first call costs several requests — what must hold is that the
    // later two cost none.
    expect(fetchMock.mock.calls.length).toBe(afterFirst);
    expect(session.auth.needsOperator).toBe(true);
  });

  it("does not latch on a failure that may pass", async () => {
    const fetchMock = stub(() => json({ error: "not_found" }, 404));

    const session = await adapter.createSession(context());
    await session.auth.token().catch(() => undefined);
    const afterFirst = fetchMock.mock.calls.length;
    await session.auth.token().catch(() => undefined);

    // Asked again: an outage is not the operator's to fix, and latching them
    // out for one would hide it behind a token chore.
    expect(fetchMock.mock.calls.length).toBeGreaterThan(afterFirst);
    expect(session.auth.needsOperator).toBe(false);
  }, 15_000);

  it("keeps core's wording for a rejected client, which is a different chore", async () => {
    stub(() => json({ error: "invalid_client" }, 401));

    const session = await adapter.createSession(context());
    const failure = await failureOf(session.auth.token());

    expect(failure).toMatchObject({ code: "auth_required" });
    expect(failure.message).toContain("rejected the credentials");
    expect(failure.message).not.toContain("7 days");
  });
});

describe("renewal", () => {
  it("holds the token for its lifetime and exchanges again once it has run out", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetchMock = stub(() => json(TOKEN));

    const session = await adapter.createSession(context());
    await session.auth.token();
    await session.auth.token();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // An hour is past `expires_in`, so core must renew without a rejection.
    vi.setSystemTime(Date.now() + 3_700_000);
    await session.auth.token();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
