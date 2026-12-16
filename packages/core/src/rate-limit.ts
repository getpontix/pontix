import { AsyncLocalStorage } from "node:async_hooks";
import { PontixError } from "./errors.js";

/**
 * How long the calls inside `withRateLimitBudget` may still wait for a slot.
 * `open` goes false once the ceiling has nothing left to protect.
 */
interface Budget {
  readonly deadline: number;
  open: boolean;
}
const budgets = new AsyncLocalStorage<Budget>();

/**
 * Runs `run` with a ceiling on how long it may wait to send its first request.
 *
 * A caller that holds a connection open (an HTTP request) cannot queue for as
 * long as a model can: past the ceiling `acquire` throws `rate_limited` with the
 * wait that would have been needed, before taking a slot. Without it, as for
 * MCP, the wait is unbounded as it always was. It travels with the async
 * context, so the adapter and the HTTP client under it need not know.
 *
 * Only the first request: once one has gone, stopping halfway would report
 * "try again" for a call that may already have changed something. And only while
 * `run` runs: a session opened inside it keeps this context for as long as it
 * lives, and must not be refused for a deadline of a call that ended.
 */
export async function withRateLimitBudget<T>(maxWaitMs: number, run: () => Promise<T>): Promise<T> {
  const budget: Budget = { deadline: Date.now() + maxWaitMs, open: true };
  try {
    return await budgets.run(budget, run);
  } finally {
    budget.open = false;
  }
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
    const budget = budgets.getStore();
    for (;;) {
      this.#refill();
      if (this.#tokens >= 1) {
        this.#tokens -= 1;
        if (budget !== undefined) budget.open = false;
        return;
      }
      const waitMs = Math.ceil((1 - this.#tokens) / this.#refillPerMs);
      if (budget?.open === true && Date.now() + waitMs > budget.deadline) {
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
