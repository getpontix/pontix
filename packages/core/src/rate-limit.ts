/**
 * Token bucket, one per adapter.
 *
 * This is not an optimisation. Politeness towards upstreams we do not own is
 * the difference between a tolerated personal tool and abuse, so the limiter
 * lives in core and adapters cannot opt out of it.
 */
export class RateLimiter {
  readonly #capacity: number;
  readonly #refillPerMs: number;
  #tokens: number;
  #lastRefill: number;

  constructor(requestsPerMinute: number) {
    // Finiteness is checked first on purpose: `NaN <= 0` is false, so a NaN
    // would pass a bare positivity guard, leave the bucket permanently NaN,
    // and spin `acquire` in a hot loop that never sends a request.
    if (!Number.isFinite(requestsPerMinute) || requestsPerMinute <= 0) {
      throw new RangeError(`requestsPerMinute must be a positive finite number, got ${requestsPerMinute}`);
    }
    this.#capacity = requestsPerMinute;
    this.#refillPerMs = requestsPerMinute / 60_000;
    this.#tokens = requestsPerMinute;
    this.#lastRefill = Date.now();
  }

  async acquire(): Promise<void> {
    for (;;) {
      this.#refill();
      if (this.#tokens >= 1) {
        this.#tokens -= 1;
        return;
      }
      const waitMs = Math.ceil((1 - this.#tokens) / this.#refillPerMs);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  #refill(): void {
    const now = Date.now();
    const elapsed = now - this.#lastRefill;
    if (elapsed <= 0) return;
    this.#tokens = Math.min(this.#capacity, this.#tokens + elapsed * this.#refillPerMs);
    this.#lastRefill = now;
  }
}
