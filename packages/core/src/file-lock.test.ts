import { chmodSync, existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileLockTimeoutError, withFileLock } from "./file-lock.js";

/** Root reads everything, so a lock it cannot read does not exist for it. */
const asRoot = process.getuid?.() === 0;

describe.skipIf(asRoot)("a lock file that cannot be read", () => {
  let dir: string;
  let lock: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-lock-"));
    lock = join(dir, "x.lock");
    writeFileSync(lock, "somebody else's");
    chmodSync(lock, 0o000);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is waited for and then given up on, never spun on", () => {
    let ran = false;
    expect(() => withFileLock(lock, () => void (ran = true), { waitMs: 60, pollMs: 5 })).toThrow(FileLockTimeoutError);
    expect(ran).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("is taken over once it is old", () => {
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(withFileLock(lock, () => "ran", { waitMs: 200, pollMs: 5 })).toBe("ran");
    expect(existsSync(lock)).toBe(false);
  });
});
