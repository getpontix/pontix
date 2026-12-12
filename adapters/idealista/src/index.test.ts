import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");
const manifest = JSON.parse(readFileSync(join(TOOLS, "..", "..", "package.json"), "utf8")) as {
  version: string;
  pontix: { browserOrigins?: string[]; category?: string; descriptions?: Record<string, string> };
  peerDependencies: Record<string, string>;
  dependencies?: unknown;
};

describe("the manifest", () => {
  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = readdirSync(TOOLS)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    expect(files.length).toBeGreaterThan(0);
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(files);
  });

  it("declares the origin it opens in a browser and the human check, and needs no credential", () => {
    expect(adapter.browserOrigins).toEqual(["https://www.idealista.com"]);
    expect(adapter.humanCheck).toEqual({ url: "https://www.idealista.com/", cookie: "datadome" });
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.sourceKind).toBe("private_api");
  });

  it("declares the same browser origins and category in package.json, which the panel reads", () => {
    expect(manifest.pontix.browserOrigins).toEqual(adapter.browserOrigins);
    expect(manifest.pontix.category).toBe(adapter.category);
  });

  it("starts at 0.1.0, depends only on core as a peer, and keeps the tile text to one short sentence each", () => {
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.dependencies).toBeUndefined();
    expect(Object.keys(manifest.peerDependencies)).toEqual(["@pontix/core"]);
    for (const locale of ["en", "es"]) {
      const text = manifest.pontix.descriptions?.[locale] ?? "";
      expect(text.length, locale).toBeGreaterThan(0);
      expect(text.length, locale).toBeLessThanOrEqual(120);
    }
  });

  it("describes every tool in English and Spanish, read-only, as third-party text, with the source line and the human check", () => {
    for (const tool of adapter.tools) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.thirdPartyData, tool.name).toEqual(["ad text written by advertisers"]);
      expect(tool.description, tool.name).toContain("Data: idealista (idealista.com)");
      expect(tool.description, tool.name).toContain("human_check_required");
      expect(tool.descriptions?.["es"], tool.name).toContain("Datos: idealista (idealista.com)");
    }
  });
});
