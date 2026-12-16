import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PontixError } from "./errors.js";
import { RateLimiter, withFirstRequestDeadline } from "./rate-limit.js";

/**
 * Politeness towards upstreams we do not own is a project rule, not an
 * optimisation, so the limiter's blocking behaviour is worth pinning down.
 */
describe("RateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a non-positive budget instead of silently allowing everything", () => {
    expect(() => new RateLimiter(0)).toThrow(RangeError);
    expect(() => new RateLimiter(-1)).toThrow(RangeError);
  });

  it("refuses NaN, which a bare positivity guard would let through", () => {
    // `NaN <= 0` is false, so NaN used to reach the bucket and spin acquire()
    // in a hot loop that never sent a request and never logged a thing.
    expect(() => new RateLimiter(Number.NaN)).toThrow(RangeError);
    expect(() => new RateLimiter(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("lets a full bucket through without waiting", async () => {
    const limiter = new RateLimiter(3);

    await expect(
      Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]),
    ).resolves.toHaveLength(3);
  });

  it("makes the request after the budget is spent wait for a refill", async () => {
    const limiter = new RateLimiter(60); // one token per second
    for (let i = 0; i < 60; i += 1) await limiter.acquire();

    let granted = false;
    const pending = limiter.acquire().then(() => {
      granted = true;
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(granted).toBe(false);

    await vi.advanceTimersByTimeAsync(600);
    await pending;
    expect(granted).toBe(true);
  });

  it("never refills beyond its capacity while idle", async () => {
    const limiter = new RateLimiter(2);
    await limiter.acquire();
    await limiter.acquire();

    await vi.advanceTimersByTimeAsync(600_000); // ten idle minutes

    await limiter.acquire();
    await limiter.acquire();

    let granted = false;
    void limiter.acquire().then(() => {
      granted = true;
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(granted).toBe(false);
  });
});

describe("withFirstRequestDeadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses a wait that would pass the deadline with rate_limited, before taking a slot", async () => {
    const limiter = new RateLimiter(6); // one token every ten seconds
    for (let i = 0; i < 6; i += 1) await limiter.acquire();

    const error = await withFirstRequestDeadline(5_000, () => limiter.acquire()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PontixError);
    expect((error as PontixError).code).toBe("rate_limited");
    expect((error as PontixError).retryAfterMs).toBeGreaterThan(5_000);

    // Nothing was taken by the refused call: the slot that refills in ten seconds is still there.
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(limiter.acquire()).resolves.toBeUndefined();
  });

  it("does not stop a call halfway: once a request has gone, the next one waits", async () => {
    const limiter = new RateLimiter(6);
    for (let i = 0; i < 5; i += 1) await limiter.acquire();

    const pending = withFirstRequestDeadline(5_000, async () => {
      await limiter.acquire();
      await limiter.acquire();
      return "done";
    });
    await vi.advanceTimersByTimeAsync(10_100);
    await expect(pending).resolves.toBe("done");
  });

  it("does not outlive its call: what was started inside it waits as usual afterwards", async () => {
    const limiter = new RateLimiter(6);
    for (let i = 0; i < 6; i += 1) await limiter.acquire();
    let wake = (): void => undefined;
    const woken = new Promise<void>((resolve) => (wake = resolve));
    let later: Promise<void> = Promise.resolve();
    await withFirstRequestDeadline(1_000, async () => {
      later = woken.then(() => limiter.acquire());
    });

    wake();
    await vi.advanceTimersByTimeAsync(10_100);
    await expect(later).resolves.toBeUndefined();
  });

  it("lets a wait that ends before the deadline finish", async () => {
    const limiter = new RateLimiter(60);
    for (let i = 0; i < 60; i += 1) await limiter.acquire();
    const pending = withFirstRequestDeadline(5_000, () => limiter.acquire());
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(pending).resolves.toBeUndefined();
  });

  it("does not limit a call made outside it", async () => {
    const limiter = new RateLimiter(6);
    for (let i = 0; i < 6; i += 1) await limiter.acquire();
    let granted = false;
    const pending = limiter.acquire().then(() => void (granted = true));
    await vi.advanceTimersByTimeAsync(10_100);
    await pending;
    expect(granted).toBe(true);
  });
});
