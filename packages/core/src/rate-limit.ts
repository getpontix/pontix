import { AsyncLocalStorage } from "node:async_hooks";
import { PontixError } from "./errors.js";

/** The latest moment a call may still be waiting for a slot, for the calls that run inside `withRateLimitBudget`. */
const budgets = new AsyncLocalStorage<{ readonly deadline: number }>();

/**
 * Runs `run` with a ceiling on how long any limiter may make it wait in total.
 *
 * A caller that holds a connection open (an HTTP request) cannot queue for as
 * long as a model can: past the ceiling `acquire` throws `rate_limited` with the
 * wait that would have been needed, before taking a slot, so nothing is spent
 * on a call that did not go. Without it, as for MCP, the wait is unbounded as it
 * always was. It travels with the async context, so the adapter and the HTTP
 * client under it need not know.
 */
export function withRateLimitBudget<T>(maxWaitMs: number, run: () => Promise<T>): Promise<T> {
  return budgets.run({ deadline: Date.now() + maxWaitMs }, run);
}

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
      const budget = budgets.getStore();
      if (budget !== undefined && Date.now() + waitMs > budget.deadline) {
        throw new PontixError("rate_limited", "This module's request limit is reached and the wait would be longer than this call may take. Try again later.", {
          retryAfterMs: waitMs,
        });
      }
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
