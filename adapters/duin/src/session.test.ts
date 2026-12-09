import { RateLimiter, type AdapterContext } from "@pontix/core/adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "./session.js";

const PASSWORD = "hunter2";

function context(extra: Record<string, string> = {}): AdapterContext {
  return {
    credentials: Object.freeze({ email: "me@example.test", password: PASSWORD, ...extra }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(600),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

interface Seen {
  readonly url: URL;
  readonly init: RequestInit;
}

interface Behaviour {
  /** Tokens handed out by the token route, in order; the last one repeats. */
  readonly tokens: readonly string[];
  /** Bearer values the data route rejects with a 401. */
  readonly rejectBearers?: readonly string[];
  /**
   * The token call, counting from one, at which the session starts being dead.
   *
   * From there the route answers 401 to every cookie except one a *second*
   * login minted. That is how "the cookie went stale and signing in again
   * fixed it" is staged without the stub needing to know why a cookie is
   * stale: the one the session opened with is the one going bad, so reviving
   * on the first login would mean it was never dead at all.
   */
  readonly deadCookieFrom?: number;
  /** NetPulse refuses the login itself, as it would a wrong password. */
  readonly refuseLogin?: boolean;
}

/**
 * One stub for both hosts, routed by path so the *host* each request reached
 * stays observable. Netpulse paths are `/np/...`; everything else is eGym.
 */
function stubServices(behaviour: Behaviour): Seen[] {
  const seen: Seen[] = [];
  let tokenCalls = 0;
  let logins = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      seen.push({ url, init });
      const headers = (init.headers ?? {}) as Record<string, string>;

      if (url.pathname === "/np/exerciser/login") {
        logins += 1;
        if (behaviour.refuseLogin === true) return new Response("{}", { status: 401 });
        const reply = new Headers({ "content-type": "application/json" });
        reply.append("set-cookie", `JSESSIONID=sess-${logins}; Path=/; HttpOnly`);
        return new Response(JSON.stringify({ uuid: "exerciser-1", homeClubUuid: "club-9" }), {
          headers: reply,
        });
      }
      if (url.pathname.endsWith("/tokens/FLS")) {
        tokenCalls += 1;
        if (behaviour.deadCookieFrom !== undefined && tokenCalls >= behaviour.deadCookieFrom) {
          // Revived only by the newest cookie, and only once a second login has
          // minted one: see `deadCookieFrom`.
          if (headers["cookie"] !== `JSESSIONID=sess-${logins}` || logins < 2) {
            return new Response("{}", { status: 401 });
          }
        }
        const index = Math.min(tokenCalls, behaviour.tokens.length) - 1;
        return new Response(JSON.stringify({ accessToken: behaviour.tokens[index] }));
      }
      const bearer = (headers["authorization"] ?? "").replace("Bearer ", "");
      if (behaviour.rejectBearers?.includes(bearer)) return new Response("{}", { status: 401 });
      return new Response("{}");
    }),
  );
  return seen;
}

const toNetpulse = (seen: Seen[]): Seen[] => seen.filter((s) => s.url.pathname.startsWith("/np/"));
const toEgym = (seen: Seen[]): Seen[] => seen.filter((s) => !s.url.pathname.startsWith("/np/"));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Duin session hosts", () => {
  it("sends the login to PONTIX_DUIN_BASE_URL and the data to PONTIX_DUIN_EGYM_BASE_URL", async () => {
    const seen = stubServices({ tokens: ["access-1"] });
    const session = await createSession(
      context({ baseUrl: "https://netpulse.example.test", egymBaseUrl: "https://egym.example.test" }),
    );

    await session.egymHttp.request("/mwa/api/ping");

    // A swapped key would send the password to the eGym host.
    expect(toNetpulse(seen).map((s) => s.url.host)).toEqual([
      "netpulse.example.test",
      "netpulse.example.test",
    ]);
    expect(toEgym(seen).map((s) => s.url.host)).toEqual(["egym.example.test"]);
    expect(seen.filter((s) => String(s.init.body ?? "").includes(PASSWORD)).map((s) => s.url.host)).toEqual(
      ["netpulse.example.test"],
    );
  });

  it("defaults to the real NetPulse and eGym hosts when both are unset", async () => {
    const seen = stubServices({ tokens: ["access-1"] });
    const session = await createSession(context());

    await session.egymHttp.request("/mwa/api/ping");

    expect(toNetpulse(seen).map((s) => s.url.origin)).toEqual([
      "https://duetsport.netpulse.com",
      "https://duetsport.netpulse.com",
    ]);
    expect(toEgym(seen).map((s) => s.url.origin)).toEqual(["https://mwa-api.int.api.egym.com"]);
  });

  it("sends NetPulse its own headers and eGym only the bearer and accept", async () => {
    const seen = stubServices({ tokens: ["access-1"] });
    const session = await createSession(context());

    await session.egymHttp.request("/mwa/api/ping");

    const login = toNetpulse(seen)[0]?.init.headers as Record<string, string>;
    expect(login["x-np-api-version"]).toBe("1.5");
    expect(login["x-np-app-version"]).toBe("4.1");
    expect(login["user-agent"]).toBe("MyDuetSports/4.1");
    expect(toEgym(seen)[0]?.init.headers).toEqual({
      accept: "application/json",
      authorization: "Bearer access-1",
    });
  });
});

describe("Duin session credentials", () => {
  it("never sends the session cookie to the eGym host", async () => {
    const seen = stubServices({ tokens: ["access-1", "access-2"], rejectBearers: ["access-1"] });
    const session = await createSession(context());

    // The 401 path is included on purpose: recovery builds headers a second time.
    await session.egymHttp.request("/mwa/api/ping");

    const egym = toEgym(seen);
    expect(egym.length).toBeGreaterThanOrEqual(2);
    for (const call of egym) {
      const headers = call.init.headers as Record<string, string>;
      expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain("cookie");
      expect(JSON.stringify(headers)).not.toContain("JSESSIONID");
    }
    // Control: the cookie did reach NetPulse, so the assertion above is not vacuous.
    expect(
      toNetpulse(seen).some(
        (s) => (s.init.headers as Record<string, string>)["cookie"] === "JSESSIONID=sess-1",
      ),
    ).toBe(true);
  });

  it("renews a rejected token from the cookie without posting the password again", async () => {
    const seen = stubServices({ tokens: ["access-1", "access-2"], rejectBearers: ["access-1"] });
    const session = await createSession(context());

    await session.egymHttp.request("/mwa/api/ping");

    const bearers = toEgym(seen).map(
      (s) => (s.init.headers as Record<string, string>)["authorization"],
    );
    expect(bearers).toEqual(["Bearer access-1", "Bearer access-2"]);
    expect(seen.filter((s) => String(s.init.body ?? "").includes(PASSWORD))).toHaveLength(1);
    expect(toNetpulse(seen).filter((s) => s.url.pathname === "/np/exerciser/login")).toHaveLength(1);
  });

  it("falls back to a full login when the cookie is dead too", async () => {
    const seen = stubServices({
      tokens: ["access-1", "access-2", "access-3"],
      rejectBearers: ["access-1"],
      deadCookieFrom: 2,
    });
    const session = await createSession(context());

    await session.egymHttp.request("/mwa/api/ping");

    expect(seen.filter((s) => String(s.init.body ?? "").includes(PASSWORD))).toHaveLength(2);
    const lastToken = toNetpulse(seen)
      .filter((s) => s.url.pathname.endsWith("/tokens/FLS"))
      .at(-1);
    expect((lastToken?.init.headers as Record<string, string>)["cookie"]).toBe("JSESSIONID=sess-2");
    const bearers = toEgym(seen).map(
      (s) => (s.init.headers as Record<string, string>)["authorization"],
    );
    expect(bearers.at(-1)).toBe("Bearer access-3");
  });

  it("exposes the gym location resolved at login", async () => {
    stubServices({ tokens: ["access-1"] });
    const session = await createSession(context());

    expect((await session.auth.token()).gymLocationId).toBe("club-9");
  });
});

describe("Duin healthcheck", () => {
  it("obtains a token and makes one authenticated eGym call", async () => {
    const seen = stubServices({ tokens: ["access-1"] });
    const session = await createSession(context());

    await session.healthcheck();

    expect(toEgym(seen)).toHaveLength(1);
    expect((toEgym(seen)[0]?.init.headers as Record<string, string>)["authorization"]).toBe(
      "Bearer access-1",
    );
  });

  it("reads the opt-ins route, which is what it calls cheap", async () => {
    const seen = stubServices({ tokens: ["access-1"] });
    const session = await createSession(context());

    await session.healthcheck();

    expect(toEgym(seen).map((s) => s.url.pathname)).toEqual(["/mwa/api/users/v1.0/opt-ins"]);
  });

  it("reports a refused password as such, before the endpoint is ever called", async () => {
    // What this pins is the observable result: the refusal is reported as an
    // authentication problem and nothing reaches eGym. It cannot tell a
    // healthcheck that signs in explicitly from one whose first eGym request
    // would sign in on its own, because core's `AuthSession` fails that request
    // before sending it; the explicit `auth.token()` is a statement about intent.
    const seen = stubServices({ tokens: ["access-1"], refuseLogin: true });
    const session = await createSession(context());

    // Core reports a refused login as the operator-action state, not a bare 401.
    await expect(session.healthcheck()).rejects.toMatchObject({ code: "auth_required" });
    expect(toEgym(seen)).toHaveLength(0);
    expect(toNetpulse(seen).map((s) => s.url.pathname)).toEqual(["/np/exerciser/login"]);
  });
});
