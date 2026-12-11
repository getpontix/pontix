import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");

describe("the fuel manifest", () => {
  it("is an official API, in Spain, and asks for no credentials", () => {
    expect(adapter.id).toBe("fuel");
    expect(adapter.sourceKind).toBe("official_api");
    expect(adapter.category).toBe("transport");
    expect(adapter.country).toBe("ES");
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.oauth).toBeUndefined();
  });

  it("offers three tools, all reads, none carrying data about people", () => {
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(["get_station", "list_products", "search_stations"]);
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
    expect(adapter.tools.every((tool) => tool.thirdPartyData === undefined)).toBe(true);
  });

  it("credits the Ministry in every tool, in both languages", () => {
    for (const tool of adapter.tools) {
      expect(tool.description).toContain("Ministerio para la Transición Ecológica");
      expect(tool.descriptions?.["es"]).toContain("Ministerio para la Transición Ecológica");
    }
  });

  it("registers every tool that has a file, and has a file for every tool", () => {
    const files = readdirSync(TOOLS)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => name.replace(/\.ts$/, "").replaceAll("-", "_"))
      .sort();
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(files);
  });
});
