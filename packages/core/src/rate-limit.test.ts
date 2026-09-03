import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "./rate-limit.js";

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
