import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TtlCache } from "./cache.js";

describe("TtlCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a stored value until its ttl elapses", () => {
    const cache = new TtlCache<string>(1_000);
    cache.set("k", "v");

    vi.advanceTimersByTime(999);
    expect(cache.get("k")).toBe("v");

    vi.advanceTimersByTime(1);
    expect(cache.get("k")).toBeUndefined();
  });

  it("calls the producer once while the entry is live", async () => {
    const cache = new TtlCache<number>(1_000);
    const produce = vi.fn(async () => 42);

    expect(await cache.wrap("k", produce)).toBe(42);
    expect(await cache.wrap("k", produce)).toBe(42);
    expect(produce).toHaveBeenCalledTimes(1);
  });

  it("calls the producer again once the entry has expired", async () => {
    const cache = new TtlCache<number>(1_000);
    const produce = vi.fn(async () => 42);

    await cache.wrap("k", produce);
    vi.advanceTimersByTime(1_001);
    await cache.wrap("k", produce);

    expect(produce).toHaveBeenCalledTimes(2);
  });

  it("evicts the oldest entry rather than growing past maxEntries", () => {
    const cache = new TtlCache<number>(60_000, 2);

    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);

    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("c")).toBe(3);
  });

  it("does not evict a live entry when overwriting a key already cached at capacity", () => {
    const cache = new TtlCache<number>(60_000, 2);
    cache.set("a", 1);
    cache.set("b", 2);

    cache.set("b", 3);

    expect(cache.get("a")).toBe(1);
    expect(cache.get("b")).toBe(3);
  });

  it("drops everything on clear", () => {
    const cache = new TtlCache<number>(60_000);
    cache.set("a", 1);

    cache.clear();

    expect(cache.get("a")).toBeUndefined();
  });
});
