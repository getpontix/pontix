import { HttpClient, RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthFlow } from "./auth.js";

function context(password = "hunter2"): AdapterContext {
  return {
    credentials: Object.freeze({ email: "me@example.test", password }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

function client(): HttpClient {
  return new HttpClient({
    baseUrl: "https://netpulse.example.test",
    adapterId: "duin",
    limiter: new RateLimiter(600),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    maxRetries: 0,
  });
}

const LOGIN = {
  uuid: "exerciser-1",
  homeClubUuid: "club-9",
  chainUuid: "chain-1",
  egymAccountId: "egym-7",
};

function json(body: unknown, init: { status?: number; cookies?: string[] } = {}): Response {
  const headers = new Headers({ "content-type": "application/json" });
  for (const cookie of init.cookies ?? []) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

/** Answers the login, then the token call, in that order. */
function stub(
  login: Response = json(LOGIN, { cookies: ["JSESSIONID=sess-1; Path=/; HttpOnly"] }),
  token: Response = json({ accessToken: "access-1" }),
): ReturnType<typeof vi.fn> {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(login)
    .mockResolvedValueOnce(token);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Duin login", () => {
  it("posts an unquoted form body with the form content type", async () => {
    const fetchMock = stub();

    await createAuthFlow(client()).login(context());

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://netpulse.example.test/np/exerciser/login");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("username=me%40example.test&password=hunter2");
    expect((init.headers as Record<string, string>)["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
  });

  it("percent-encodes characters that would otherwise split the form", async () => {
    const fetchMock = stub();

    await createAuthFlow(client()).login(context("p@ss w&rd=1"));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const form = new URLSearchParams(String(init.body));
    expect(form.get("password")).toBe("p@ss w&rd=1");
    expect(form.get("username")).toBe("me@example.test");
  });

  it("keeps only the name=value pair of the session cookie, not its attributes", async () => {
    stub(json(LOGIN, { cookies: ["other=1; Path=/", "JSESSIONID=sess-1; Path=/; Secure; HttpOnly"] }));

    const result = await createAuthFlow(client()).login(context());

    expect(result.token.cookie).toBe("JSESSIONID=sess-1");
  });

  it("uses that cookie, and the exerciser id, for the token call", async () => {
    const fetchMock = stub();

    const result = await createAuthFlow(client()).login(context());

    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(
      "https://netpulse.example.test/np/micro-web-app/v1.0/exercisers/exerciser-1/tokens/FLS",
    );
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>)["cookie"]).toBe("JSESSIONID=sess-1");
    expect(result.token).toEqual({
      cookie: "JSESSIONID=sess-1",
      access: "access-1",
      exerciserId: "exerciser-1",
      gymLocationId: "club-9",
    });
  });

  it("publishes no expiry, so core recovers from a rejected request", async () => {
    stub();

    const result = await createAuthFlow(client()).login(context());

    expect(result.expiresAt).toBeUndefined();
  });

  it("authorizes with the bearer alone, never the cookie", () => {
    const headers = createAuthFlow(client()).authorize({
      cookie: "JSESSIONID=sess-1",
      access: "access-1",
      exerciserId: "exerciser-1",
      gymLocationId: "club-9",
    });

    expect(headers).toEqual({ authorization: "Bearer access-1" });
  });

  it.each([
    ["no exerciser id", { homeClubUuid: "club-9" }],
    ["no home club", { uuid: "exerciser-1" }],
    ["an empty exerciser id", { uuid: "", homeClubUuid: "club-9" }],
  ])("reports a login with %s as a shape change", async (_label, body) => {
    stub(json(body, { cookies: ["JSESSIONID=sess-1"] }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
      adapterId: "duin",
    });
  });

  it("skips cookies with other names, including one that only starts like ours", async () => {
    // `JSESSIONIDX` begins with the name we want and is not it. Matching on the
    // bare prefix would send this value to the token route as the session.
    stub(
      json(LOGIN, {
        cookies: ["AWSALB=lb-1; Path=/", "JSESSIONIDX=impostor; Path=/", "JSESSIONID=sess-1; Path=/; HttpOnly"],
      }),
    );

    const result = await createAuthFlow(client()).login(context());

    expect(result.token.cookie).toBe("JSESSIONID=sess-1");
  });

  it("reports drift when only other cookies are set", async () => {
    stub(json(LOGIN, { cookies: ["AWSALB=lb-1; Path=/", "JSESSIONIDX=impostor"] }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("refuses a session cookie that is present but empty", async () => {
    // `JSESSIONID=` is not a session. Accepting it would send a blank cookie to
    // the token route and report whatever came back as the member's problem.
    stub(json(LOGIN, { cookies: ["JSESSIONID=; Path=/; HttpOnly"] }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("refuses to sign in with a credential that was never resolved", async () => {
    // Unreachable through the runtime, which reports a module with missing
    // required credentials as unavailable before it starts. Asserted anyway:
    // the alternative, posting an empty password to a real login, is the one
    // outcome worth making impossible.
    const fetchMock = stub();
    const noPassword = { ...context(), credentials: Object.freeze({ email: "me@example.test" }) };

    await expect(createAuthFlow(client()).login(noPassword)).rejects.toMatchObject({
      code: "auth_required",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a login that sets no session cookie as a shape change", async () => {
    stub(json(LOGIN));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("reports a login that is not JSON as a shape change", async () => {
    stub(new Response("<html>", { status: 200 }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("reports a token response without a token as a shape change, never a bearer named null", async () => {
    stub(undefined, json({ accessToken: null }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("never puts the password in the error when the shape is wrong", async () => {
    stub(json({ detail: "ok" }, { cookies: ["JSESSIONID=sess-1"] }));

    let message = "";
    try {
      await createAuthFlow(client()).login(context());
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toContain("hunter2");
    expect(message).toContain("Keys received");
  });

  it("lets a rejected login stay auth_failed", async () => {
    stub(json({ message: "bad" }, { status: 401 }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });
});

describe("Duin renewal", () => {
  const current = {
    cookie: "JSESSIONID=sess-1",
    access: "access-1",
    exerciserId: "exerciser-1",
    gymLocationId: "club-9",
  };

  it("re-fetches the token with the cookie and posts nothing", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ accessToken: "access-2" }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await createAuthFlow(client()).renew?.(current, context());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/exercisers/exerciser-1/tokens/FLS");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)["cookie"]).toBe("JSESSIONID=sess-1");
    expect(result?.token).toEqual({ ...current, access: "access-2" });
  });

  it("lets a dead cookie stay auth_failed, so core can fall back to a login", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({}, { status: 401 })));

    await expect(createAuthFlow(client()).renew?.(current, context())).rejects.toMatchObject({
      code: "auth_failed",
    });
  });

  it("calls a token route it cannot read a rejection too, rather than wedging", async () => {
    // Nobody has watched NetPulse answer a dead session here. If it serves a
    // sign-in page with a 200, core would rethrow `upstream_changed` and the
    // connector would keep presenting the same dead cookie until a restart.
    // Renewal is the one place where "the session ended" is cheaper than
    // "they redesigned the API", so it is read that way and costs one login.
    for (const unreadable of [
      new Response("<html>sign in</html>", { status: 200 }),
      json({ nothing: "useful" }),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(unreadable));

      await expect(createAuthFlow(client()).renew?.(current, context())).rejects.toMatchObject({
        code: "auth_failed",
      });
      vi.unstubAllGlobals();
    }
  });

  it("stops offering a new session once a fresh one could not buy a token either", async () => {
    // The route drifted, not the session. Without this, every eGym rejection
    // would say "sign in again", core would post the member's password, the
    // login would fail the same way, and the next tool call would do it all
    // over again — a password at a service that is already refusing to answer.
    const flow = createAuthFlow(client());
    const drifted = (): Response => json({ nothing: "useful" });

    // A login that opens a session and still cannot read a token.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(LOGIN, { cookies: ["JSESSIONID=sess-2; Path=/"] }))
        .mockResolvedValueOnce(drifted()),
    );
    await expect(flow.login(context())).rejects.toMatchObject({ code: "upstream_changed" });
    vi.unstubAllGlobals();

    // From here renewal reports drift, so core rethrows instead of logging in.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(drifted()));
    await expect(flow.renew?.(current, context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });

  it("forgets a failed login once a later one succeeds, so a dead cookie can recover again", async () => {
    // `tokenRouteFailedOnAFreshSession` is what stops renewal offering "sign in
    // again". If a successful login did not clear it, one bad moment on the
    // token route would turn off the recovery from a dead cookie for the rest of
    // the process, and nothing else would notice.
    const flow = createAuthFlow(client());

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(LOGIN, { cookies: ["JSESSIONID=sess-2; Path=/"] }))
        .mockResolvedValueOnce(json({ nothing: "useful" })),
    );
    await expect(flow.login(context())).rejects.toMatchObject({ code: "upstream_changed" });
    vi.unstubAllGlobals();

    // The route works again, and a login gets a token through it.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json(LOGIN, { cookies: ["JSESSIONID=sess-3; Path=/"] }))
        .mockResolvedValueOnce(json({ accessToken: "access-3" })),
    );
    await flow.login(context());
    vi.unstubAllGlobals();

    // Now a sign-in page where a token should be reads as an ended session.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>sign in</html>")));
    await expect(flow.renew?.(current, context())).rejects.toMatchObject({ code: "auth_failed" });
  });

  it("still reports an unreadable token route during login as a shape change", async () => {
    // The same answer, the other way round: at login there is no cheaper
    // explanation to prefer and nothing to fall back to, so drift stays drift.
    stub(undefined, json({ nothing: "useful" }));

    await expect(createAuthFlow(client()).login(context())).rejects.toMatchObject({
      code: "upstream_changed",
    });
  });
});
