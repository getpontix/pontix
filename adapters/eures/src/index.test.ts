import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");
const manifest = JSON.parse(readFileSync(join(TOOLS, "..", "..", "package.json"), "utf8")) as {
  version: string;
  private?: boolean;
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
    expect(files).toEqual(["get_offer", "search_offers"]);
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(files);
  });

  it("identifies itself as the European jobs connector", () => {
    expect(adapter.id).toBe("eures");
    expect(adapter.displayName).toBe("EURES");
    expect(adapter.category).toBe("jobs");
  });

  it("needs no browser, no human check and no credential: plain HTTP", () => {
    expect(adapter.browserOrigins).toBeUndefined();
    expect(adapter.humanCheck).toBeUndefined();
    expect(manifest.pontix.browserOrigins).toBeUndefined();
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.sourceKind).toBe("private_api");
  });

  it("declares the same category in package.json, which the panel reads", () => {
    expect(manifest.pontix.category).toBe(adapter.category);
  });

  it("is publishable, past 0.0.x, depends only on core as a peer, and keeps the tile text to one short sentence each", () => {
    expect(manifest.private).toBeUndefined();
    expect(manifest.version).toMatch(/^(0\.[1-9]\d*|[1-9]\d*\.\d+)\.\d+$/);
    expect(manifest.dependencies).toBeUndefined();
    expect(Object.keys(manifest.peerDependencies)).toEqual(["@pontix/core"]);
    for (const locale of ["en", "es"]) {
      const text = manifest.pontix.descriptions?.[locale] ?? "";
      expect(text.length, locale).toBeGreaterThan(0);
      expect(text.length, locale).toBeLessThanOrEqual(120);
    }
  });

  it("describes every tool in English and Spanish, read-only, as third-party text, with the source line", () => {
    for (const tool of adapter.tools) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.thirdPartyData, tool.name).toEqual(["vacancy text written by employers"]);
      expect(tool.description, tool.name).toContain("Data: EURES (europa.eu/eures)");
      expect(tool.descriptions?.["es"], tool.name).toContain("Datos: EURES (europa.eu/eures)");
      expect(tool.description, tool.name).toContain("contact details are never returned");
      expect(tool.descriptions?.["es"], tool.name).toContain("Nunca se devuelven los datos de contacto");
    }
  });
});
