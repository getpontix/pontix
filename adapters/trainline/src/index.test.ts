import { readFileSync, readdirSync } from "node:fs";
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

  it("declares the origins it opens in a browser and the human check, and needs no credential", () => {
    expect(adapter.browserOrigins).toEqual(["https://www.thetrainline.com"]);
    expect(adapter.humanCheck).toEqual({ url: "https://www.thetrainline.com/es", cookie: "datadome" });
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.sourceKind).toBe("private_api");
  });

  it("declares the same browser origins in package.json, which the panel reads for the icon", () => {
    const manifest = JSON.parse(readFileSync(join(TOOLS, "..", "..", "package.json"), "utf8")) as {
      pontix: { browserOrigins?: string[] };
    };
    expect(manifest.pontix.browserOrigins).toEqual(adapter.browserOrigins);
  });

  it("describes every tool in English and Spanish, read-only, with the source line and the human check", () => {
    for (const tool of adapter.tools) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.description, tool.name).toContain("Data: Trainline (thetrainline.com)");
      expect(tool.description, tool.name).toContain("human_check_required");
      expect(tool.descriptions?.["es"], tool.name).toContain("Datos: Trainline (thetrainline.com)");
    }
  });
});
