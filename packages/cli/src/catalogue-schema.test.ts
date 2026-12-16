import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PontixError, type Adapter, type AdapterSession } from "@pontix/core";
import { connectorCatalogue, type AccountsPort } from "@pontix/mcp-runtime";
import { describe, expect, it } from "vitest";
import { adapterManifests, isPublishableAdapter, workspaceRoot } from "./adapter-contract.js";

/**
 * The catalogue describes every tool of every adapter this checkout holds, as a
 * REST route or a command line will have to. A schema that cannot be written
 * would only show when somebody lists the tools, so it is tried here, on the
 * real ones.
 */
const accounts: AccountsPort = {
  names: () => ["principal", "work"],
  primary: () => "principal",
  boundPrimary: () => "principal",
  boundLegacyPrimary: () => false,
  resolve() {
    throw new PontixError("invalid_input", "The catalogue never calls a tool here.");
  },
};

const root = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
const publishable = (root === undefined ? [] : adapterManifests(join(root, "adapters"))).filter((one) =>
  isPublishableAdapter(one.directory, one.manifest),
);

describe("the catalogue over every publishable adapter", () => {
  it("found the adapters", () => {
    expect(root !== undefined && readdirSync(join(root, "adapters")).length).toBeGreaterThan(0);
    expect(publishable.length).toBeGreaterThan(5);
  });

  it.each(publishable.map((one) => [one.directory, one] as const))("%s: every tool has a JSON Schema, and `account` where it routes one", async (_directory, one) => {
    const main = (one.manifest as { main?: string }).main ?? "./dist/index.js";
    const loaded = (await import(pathToFileURL(join(dirname(one.path), main)).href)) as { default: Adapter<AdapterSession> };
    // Everything open, so every tool is listed.
    const listed = connectorCatalogue(loaded.default, accounts, { allowWrites: true, allowThirdPartyData: true });

    expect(listed.length).toBe(loaded.default.tools.length);
    for (const entry of listed) {
      expect(entry.inputJsonSchema, entry.name).toMatchObject({ type: "object" });
      const properties = (entry.inputJsonSchema as { properties?: Record<string, unknown> }).properties ?? {};
      if (entry.accounts !== undefined) expect(properties, `${entry.name} routes accounts`).toHaveProperty("account");
      expect(() => JSON.stringify(entry.inputJsonSchema)).not.toThrow();
    }
  });
});
