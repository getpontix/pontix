import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");

/**
 * One file per tool bought a way to lose one: a file that exists and never
 * reaches `tools: []` is a tool nobody can call and nothing reports.
 */
describe("the manifest and the tools directory", () => {
  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = readdirSync(TOOLS)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    const registered = adapter.tools.map((tool) => tool.name).sort();

    expect(files.length).toBeGreaterThan(0);
    expect(registered).toEqual(files);
  });

  it("describes every tool in English and Spanish, with the licence line", () => {
    for (const tool of adapter.tools) {
      expect(tool.description, tool.name).toContain("Data: Renfe (CC BY 4.0)");
      expect(tool.descriptions?.["es"], tool.name).toContain("Datos: Renfe (CC BY 4.0)");
    }
  });
});
