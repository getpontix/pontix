import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");

/**
 * One file per tool bought a way to lose one.
 *
 * A tool now lives in its own file and is registered by hand in the manifest,
 * so a file that exists and never reaches `tools: []` is a tool nobody can
 * call and nothing reports — it does not fail to compile, and no other test
 * misses it. This is the check that says so.
 */
describe("the manifest and the tools directory", () => {
  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = readdirSync(TOOLS)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      // `list-events.ts` holds `list_events`: the filename is the tool's name,
      // which is what makes the two lists comparable at all.
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    const registered = adapter.tools.map((tool) => tool.name).sort();

    expect(files.length).toBeGreaterThan(0);
    expect(registered).toEqual(files);
  });
});
