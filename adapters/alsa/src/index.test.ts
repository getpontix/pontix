import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");

describe("the manifest", () => {
  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = readdirSync(TOOLS)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    expect(files.length).toBeGreaterThan(0);
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(files);
  });

  it("declares the one origin it opens in a browser, and needs no credential", () => {
    expect(adapter.browserOrigins).toEqual(["https://www.alsa.es"]);
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.sourceKind).toBe("browser_automation");
  });

  it("describes every tool in English and Spanish, read-only, with the source line", () => {
    for (const tool of adapter.tools) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.description, tool.name).toContain("Data: ALSA (alsa.es)");
      expect(tool.descriptions?.["es"], tool.name).toContain("Datos: ALSA (alsa.es)");
    }
  });
});
