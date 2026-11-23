import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panelStamp, watchEnabled } from "./watch-enabled.js";

/**
 * Following the panel's file while the server runs. Polled quickly here; the
 * real interval is two seconds and nothing else about it differs.
 */
const INSTALLED = ["alpha", "beta", "gamma"] as const;

let dir: string;
let path: string;
let applied: string[][];
let stop: () => void;

const write = (content: unknown) =>
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));

/** Differently sized each time, so a rewrite in the same millisecond still changes the stamp. */
const choose = (enabled: string[]) => write({ enabled, note: "x".repeat(applied.length + enabled.join("").length) });

function watch(initial: readonly string[], since?: string): void {
  stop = watchEnabled({
    installed: INSTALLED,
    applied: initial,
    path,
    pollMs: 10,
    ...(since === undefined ? {} : { since }),
    logger: createLogger("error", "test"),
    setEnabled: async (ids) => {
      applied.push([...ids]);
    },
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-watch-"));
  path = join(dir, "panel.json");
  applied = [];
  write({ enabled: ["alpha"] });
});
afterEach(() => {
  stop?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("following the panel's file", () => {
  it("applies a change made after the startup read but before the watcher began", async () => {
    const since = panelStamp(path);
    choose(["alpha", "beta"]);

    watch(["alpha"], since);

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("applies the modules the file now lists", async () => {
    watch(["alpha"]);

    choose(["alpha", "beta"]);

    await vi.waitFor(() => expect(applied).toEqual([["alpha", "beta"]]));
  });

  it("ignores ids that are not installed", async () => {
    watch(["alpha"]);

    choose(["beta", "lupa"]);

    await vi.waitFor(() => expect(applied).toEqual([["beta"]]));
  });

  it("serves none for an empty list", async () => {
    watch(["alpha"]);

    choose([]);

    await vi.waitFor(() => expect(applied).toEqual([[]]));
  });

  it("serves everything installed when the file is deleted", async () => {
    watch(["alpha"]);

    unlinkSync(path);

    await vi.waitFor(() => expect(applied).toEqual([[...INSTALLED]]));
  });

  it("keeps the current set for a truncated or invalid file", async () => {
    watch(["alpha"]);

    write('{ "enabled": ["alp');
    await new Promise((done) => setTimeout(done, 100));
    write('{"enabled":"alpha","pad":"xxxxxxxxxxxxxxxx"}');
    await new Promise((done) => setTimeout(done, 100));

    expect(applied).toEqual([]);

    // And it still follows once the file is whole again.
    choose(["gamma"]);
    await vi.waitFor(() => expect(applied).toEqual([["gamma"]]));
  });

  it("does not apply a change that selects what is already being served", async () => {
    watch(["alpha"]);

    write({ enabled: ["alpha", "lupa"] });
    await new Promise((done) => setTimeout(done, 100));

    expect(applied).toEqual([]);
  });
});
