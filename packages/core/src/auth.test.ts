import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthSession, bearer, type AuthFlow } from "./auth.js";
import { PontixError } from "./errors.js";
import { RateLimiter } from "./rate-limit.js";
import type { AdapterContext } from "./adapter.js";

/**
 * Two real lifecycles exist among the services this project targets, and a
 * design validated against only one of them is a design that has fooled you:
 *
 * - **Reactive** (Mercadona, Lupa): no expiry is published, so the only way to
 *   learn the token died is a rejected request. Recovery is a full login.
 * - **Proactive** (Playtomic): the service publishes an expiry and offers a
 *   refresh endpoint, so a request should never fail for staleness at all.
 *
 * Both are covered here against fake flows, so the contract is pinned down
 * before any real adapter depends on it.
 */

function context(): AdapterContext {
  return {
    credentials: Object.freeze({ email: "me@example.test", password: "hunter2" }),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    limiter: new RateLimiter(60),
    persistCredential: async () => undefined,
    files: { save: () => Promise.reject(new Error("no file store in this test")), list: () => Promise.reject(new Error("no file store in this test")), open: () => Promise.reject(new Error("no file store in this test")) },
  };
}

const rejected = (): PontixError => new PontixError("auth_failed", "upstream rejected credentials");

describe("AuthSession — reactive flow (no published expiry, no renewal)", () => {
  function reactiveFlow(): AuthFlow<string> & { login: ReturnType<typeof vi.fn> } {
    let issued = 0;
    const login = vi.fn(async () => ({ token: `token-${(issued += 1)}` }));
    return { login, authorize: (token: string) => bearer(token) };
  }

  it("authenticates lazily and reuses the token across calls", async () => {
    const flow = reactiveFlow();
    const session = new AuthSession(flow, context(), "fake");

    expect(flow.login).not.toHaveBeenCalled();
    expect(await session.headers()).toEqual({ authorization: "Bearer token-1" });
    expect(await session.headers()).toEqual({ authorization: "Bearer token-1" });
    expect(flow.login).toHaveBeenCalledTimes(1);
  });

  it("authenticates again once the token has been marked dead", async () => {
    const flow = reactiveFlow();
    const session = new AuthSession(flow, context(), "fake");
    await session.headers();

    session.invalidate();

    expect(await session.headers()).toEqual({ authorization: "Bearer token-2" });
    expect(flow.login).toHaveBeenCalledTimes(2);
  });

  it("collapses concurrent callers into a single authentication", async () => {
    // The failure this prevents: a model fires ten tool calls in parallel, all
    // holding a dead token, and the adapter hits an upstream login ten times.
    const flow = reactiveFlow();
    const session = new AuthSession(flow, context(), "fake");

    const results = await Promise.all(Array.from({ length: 10 }, () => session.headers()));

    expect(flow.login).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((h) => h["authorization"])).size).toBe(1);
  });

  it("turns a rejected login into auth_required and stops trying", async () => {
    const login = vi.fn(async () => {
      throw rejected();
    });
    const session = new AuthSession<string>(
      { login, authorize: bearer },
      context(),
      "mercadona",
    );

    await expect(session.headers()).rejects.toMatchObject({
      code: "auth_required",
      adapterId: "mercadona",
    });
    // Latched: hammering someone else's login endpoint on every subsequent
    // tool call would be both rude and useless.
    await expect(session.headers()).rejects.toMatchObject({ code: "auth_required" });
    expect(session.needsOperator).toBe(true);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("says what a flow's own auth_required said, instead of its generic wording", async () => {
    const own = "Your refresh token is a week old; replace it.";
    const login = vi.fn(async () => {
      throw new PontixError("auth_required", own, { adapterId: "specific" });
    });
    const session = new AuthSession<string>({ login, authorize: bearer }, context(), "specific");

    const first = await session.headers().then(
      () => undefined,
      (error: unknown) => error as PontixError,
    );

    expect(first).toMatchObject({ code: "auth_required", adapterId: "specific", message: own });
    // Still latched, and still saying it: the message must outlive the first call.
    await expect(session.headers()).rejects.toMatchObject({ code: "auth_required", message: own });
    await expect(session.token()).rejects.toMatchObject({ code: "auth_required", message: own });
    expect(session.needsOperator).toBe(true);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("keeps its generic wording for a bare rejection", async () => {
    const login = vi.fn(async () => {
      throw rejected();
    });
    const session = new AuthSession<string>({ login, authorize: bearer }, context(), "mercadona");

    const failure = await session.headers().then(
      () => undefined,
      (error: unknown) => error as PontixError,
    );

    expect(failure?.message).toContain('The service rejected the credentials for "mercadona"');
    expect(failure?.cause).toBeInstanceOf(PontixError);
    await expect(session.headers()).rejects.toMatchObject({ message: failure?.message });
  });

  it("names the account in the generic wording when one is given", async () => {
    const login = vi.fn(async () => {
      throw rejected();
    });
    const session = new AuthSession<string>({ login, authorize: bearer }, context(), "mercadona", {
      account: "work",
    });

    await expect(session.headers()).rejects.toMatchObject({
      message: expect.stringContaining('"mercadona" (account "work")'),
    });
  });

  it("does not latch when login fails for a transient reason", async () => {
    const login = vi
      .fn<() => Promise<{ token: string }>>()
      .mockRejectedValueOnce(new PontixError("upstream_unavailable", "gateway is down"))
      .mockResolvedValueOnce({ token: "token-after-blip" });
    const session = new AuthSession<string>({ login, authorize: bearer }, context(), "fake");

    await expect(session.headers()).rejects.toMatchObject({ code: "upstream_unavailable" });

    expect(session.needsOperator).toBe(false);
    expect(await session.headers()).toEqual({ authorization: "Bearer token-after-blip" });
  });
});

describe("AuthSession — proactive flow (published expiry and a renewal endpoint)", () => {
  interface Tokens {
    readonly access: string;
    readonly refresh: string;
  }

  function proactiveFlow(): AuthFlow<Tokens> & {
    login: ReturnType<typeof vi.fn>;
    renew: ReturnType<typeof vi.fn>;
  } {
    let generation = 0;
    const issue = (): { token: Tokens; expiresAt: number } => {
      generation += 1;
      return {
        token: { access: `access-${generation}`, refresh: `refresh-${generation}` },
        expiresAt: Date.now() + 600_000,
      };
    };
    return {
      login: vi.fn(async () => issue()),
      renew: vi.fn(async () => issue()),
      authorize: (token: Tokens) => bearer(token.access),
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps using a token that is still comfortably fresh", async () => {
    const flow = proactiveFlow();
    const session = new AuthSession(flow, context(), "playtomic");
    await session.headers();

    vi.advanceTimersByTime(60_000);

    expect(await session.headers()).toEqual({ authorization: "Bearer access-1" });
    expect(flow.renew).not.toHaveBeenCalled();
  });

  it("renews before the expiry rather than waiting for a request to fail", async () => {
    const flow = proactiveFlow();
    const session = new AuthSession(flow, context(), "playtomic");
    await session.headers();

    // Inside the skew window: still valid upstream, but not worth risking.
    vi.advanceTimersByTime(580_000);

    expect(await session.headers()).toEqual({ authorization: "Bearer access-2" });
    expect(flow.renew).toHaveBeenCalledTimes(1);
    expect(flow.login).toHaveBeenCalledTimes(1);
  });

  it("hands renewal the dead token, because the refresh half travels with it", async () => {
    const flow = proactiveFlow();
    const session = new AuthSession(flow, context(), "playtomic");
    await session.headers();

    session.invalidate();
    await session.headers();

    expect(flow.renew).toHaveBeenCalledWith(
      { access: "access-1", refresh: "refresh-1" },
      expect.anything(),
    );
  });

  it("falls back to a full login when renewal is rejected", async () => {
    // Ordinary, not exceptional: services rotate refresh tokens and expire them.
    const flow = proactiveFlow();
    flow.renew.mockRejectedValueOnce(rejected());
    const session = new AuthSession(flow, context(), "playtomic");
    await session.headers();

    session.invalidate();

    expect(await session.headers()).toEqual({ authorization: "Bearer access-2" });
    expect(flow.login).toHaveBeenCalledTimes(2);
    expect(session.needsOperator).toBe(false);
  });

  it("latches only when the fallback login is rejected too", async () => {
    const flow = proactiveFlow();
    flow.renew.mockRejectedValueOnce(rejected());
    flow.login.mockResolvedValueOnce({
      token: { access: "access-1", refresh: "refresh-1" },
      expiresAt: Date.now() + 600_000,
    });
    const session = new AuthSession(flow, context(), "playtomic");
    await session.headers();
    flow.login.mockRejectedValueOnce(rejected());

    session.invalidate();

    await expect(session.headers()).rejects.toMatchObject({ code: "auth_required" });
    expect(session.needsOperator).toBe(true);
  });
});

describe("AuthSession — token placement", () => {
  it("lets an adapter send several custom headers instead of a bearer token", async () => {
    // Lupa authenticates with `token`, `uuid` and a rolling `lbinstanceid`;
    // assuming `Authorization: Bearer` in shared code would exclude it.
    interface LupaToken {
      readonly token: string;
      readonly uuid: string;
      readonly instanceId: string;
    }
    const session = new AuthSession<LupaToken>(
      {
        async login() {
          return { token: { token: "t", uuid: "u", instanceId: "i" } };
        },
        authorize: (t) => ({ token: t.token, uuid: t.uuid, lbinstanceid: t.instanceId }),
      },
      context(),
      "lupa",
    );

    expect(await session.headers()).toEqual({ token: "t", uuid: "u", lbinstanceid: "i" });
  });

  it("exposes the raw token for adapters that need more than headers", async () => {
    // Mercadona's login returns a customer id that later paths interpolate.
    const session = new AuthSession<{ access: string; customerId: string }>(
      {
        async login() {
          return { token: { access: "a", customerId: "42" } };
        },
        authorize: (t) => bearer(t.access),
      },
      context(),
      "mercadona",
    );

    expect((await session.token()).customerId).toBe("42");
  });
});
