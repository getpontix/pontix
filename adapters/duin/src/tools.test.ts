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
 *
 * The two lists agreeing is the whole invariant. Requiring them to be non-empty
 * as well forbade the one state where nothing is wrong: a connector that is
 * scaffolded and declares no tools yet. Every adapter passes through it, and a
 * scaffold that cannot be green teaches the next person to ignore a red suite.
 */
describe("the manifest and the tools directory", () => {
  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = toolFiles()
      // `get-player.ts` holds `get_player`: the filename is the tool's name,
      // which is what makes the two lists comparable at all.
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    const registered = adapter.tools.map((tool) => tool.name).sort();

    expect(registered).toEqual(files);
  });
});

/** The tool files on disk, or none when there is not yet a directory for them. */
function toolFiles(): string[] {
  let entries: readonly string[];
  try {
    entries = readdirSync(TOOLS);
  } catch (error) {
    // A missing directory is how an adapter looks before its first tool.
    // Anything else — a permission problem, a file sitting where the directory
    // belongs — is not that, and swallowing it would let this check quietly
    // stop running while still reporting green.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
  return entries.filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
}
