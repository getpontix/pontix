import { describe, expect, it } from "vitest";
import { BackgroundConfirmations } from "./confirming.js";

describe("BackgroundConfirmations", () => {
  it("runs one task per key and forgets it when it ends", async () => {
    const runs = new BackgroundConfirmations();
    let release!: () => void;
    let started = 0;
    const task = (): Promise<void> => {
      started += 1;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };

    runs.start("shop@", task, () => {});
    runs.start("shop@", task, () => {});
    runs.start("shop@maria", () => Promise.resolve(), () => {});

    expect(started).toBe(1);
    expect(runs.isRunning("shop")).toBe(true);
    expect(runs.isRunning("gym")).toBe(false);

    release();
    await runs.idle();
    expect(runs.isRunning("shop")).toBe(false);

    runs.start("shop@", () => Promise.resolve(), () => {});
    await runs.idle();
  });

  it("hands a failing task to onError instead of rejecting", async () => {
    const runs = new BackgroundConfirmations();
    const seen: unknown[] = [];

    runs.start("shop@", () => Promise.reject(new Error("boom")), (error) => seen.push(error));
    await runs.idle();

    expect(seen).toHaveLength(1);
    expect((seen[0] as Error).message).toBe("boom");
    expect(runs.isRunning("shop")).toBe(false);
  });
});
