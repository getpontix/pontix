import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import adapter from "./index.js";

const TOOLS = join(dirname(fileURLToPath(import.meta.url)), "tools");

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

  it("is read-only, official-source, Spanish and unverified until a live run says otherwise", () => {
    expect(adapter.tools.every((tool) => tool.readOnly)).toBe(true);
    expect(adapter.tools.every((tool) => tool.descriptions?.["es"] !== undefined)).toBe(true);
    expect(adapter).toMatchObject({ id: "datadis", sourceKind: "official_api", category: "utility", country: "ES" });
    expect("verifiedAt" in adapter).toBe(false);
  });
});
