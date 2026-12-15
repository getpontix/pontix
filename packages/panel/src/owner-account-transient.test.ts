import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A fault while reading says nothing about the file. If it were remembered, one
 * EMFILE would lock the owner out until the panel restarted.
 */

const fault = vi.hoisted(() => ({ on: false }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (fault.on) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      return actual.readFileSync(...args);
    }) as typeof actual.readFileSync,
  };
});

import { OwnerAccountStore } from "./owner-account.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-owner-transient-"));
  fault.on = false;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("transient read faults", () => {
  it("are not cached: the same untouched file is valid again once the fault clears", async () => {
    const store = new OwnerAccountStore(join(dir, "owner.json"));
    await store.create("ana", "correct horse battery");
    const reader = new OwnerAccountStore(join(dir, "owner.json"));

    fault.on = true;
    expect(reader.read()).toEqual({ state: "invalid", reason: "unreadable" });

    fault.on = false;
    expect(reader.read().state).toBe("valid");
  });
});
