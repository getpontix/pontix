import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfig, writeConfig } from "./config.js";

/**
 * `pontix serve` follows this file while it runs, so how it is written matters
 * as much as what it says.
 */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-panel-config-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("writing the panel config", () => {
  it("round-trips and leaves only the config behind", () => {
    const path = join(dir, "panel.json");

    writeConfig(path, { enabled: ["gcal", "wallapop"] });
    writeConfig(path, { enabled: ["gcal"] });

    expect(readConfig(path)).toEqual({ enabled: ["gcal"] });
    // The staging file is renamed over the config, not left beside it.
    expect(readdirSync(dir)).toEqual(["panel.json"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("creates the directory when there is none", () => {
    const path = join(dir, "nested", "panel.json");

    writeConfig(path, { enabled: ["gcal"] });

    expect(readConfig(path)).toEqual({ enabled: ["gcal"] });
  });

  it("replaces the file whole: the old content is never mixed with the new", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: Array.from({ length: 500 }, (_, i) => `module-${i}`) }));
    const before = statSync(path).ino;

    writeConfig(path, { enabled: ["gcal"] });

    // A rename puts a different file in place; rewriting the same file in
    // place is what would reuse the inode, and what a reader could catch
    // half done.
    expect(statSync(path).ino).not.toBe(before);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ enabled: ["gcal"] });
  });

  it("leaves no partial file when the write cannot complete", () => {
    // A directory where the file should be: the rename is refused.
    const path = join(dir, "panel.json");
    mkdirSync(path);
    writeFileSync(join(path, "keep"), "x");

    expect(() => writeConfig(path, { enabled: ["gcal"] })).toThrow();

    expect(readdirSync(dir)).toEqual(["panel.json"]);
    expect(readdirSync(path)).toEqual(["keep"]);
  });
});
