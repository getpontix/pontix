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

  it("declares the origins it opens in a browser and where the site keeps its token, and needs no credential", () => {
    expect(adapter.browserOrigins).toEqual(["https://yosoymas.masmovil.es", "https://api-masmovil.masmovil.es", "https://nuevosservicios.masmovil.es"]);
    expect(adapter.browserAuth).toEqual({
      origin: "https://yosoymas.masmovil.es",
      storage: "localStorage",
      key: "ecare-credentials-store",
      jsonPath: "accessToken",
      expiresPath: "expires_at",
      scheme: "Bearer",
      hosts: ["https://api-masmovil.masmovil.es"],
      signInOrigins: ["https://auth.masmovil.es"],
    });
    // The yosoymas token is signed only onto the API: the energy portal gets its own token from its own magic-link exchange.
    expect(adapter.browserAuth?.hosts).not.toContain("https://nuevosservicios.masmovil.es");
    expect(adapter.humanCheck).toBeUndefined();
    expect(adapter.credentials.fields).toEqual([]);
    expect(adapter.sourceKind).toBe("private_api");
  });

  it("declares the same browser origins and category in package.json, which the panel reads", () => {
    expect(manifest.pontix.browserOrigins).toEqual(adapter.browserOrigins);
    expect(manifest.pontix.category).toBe(adapter.category);
  });

  it("is past 0.0.x, depends only on core as a peer, and keeps the tile text to one short sentence each", () => {
    // release-please moves the version on; it must only never be a 0.0.x one, which npm treats as unstable.
    expect(manifest.version).toMatch(/^(0\.[1-9]\d*|[1-9]\d*\.\d+)\.\d+$/);
    expect(manifest.dependencies).toBeUndefined();
    expect(Object.keys(manifest.peerDependencies)).toEqual(["@pontix/core"]);
    for (const locale of ["en", "es"]) {
      const text = manifest.pontix.descriptions?.[locale] ?? "";
      expect(text.length, locale).toBeGreaterThan(0);
      expect(text.length, locale).toBeLessThanOrEqual(120);
    }
  });

  it("describes every tool in English and Spanish, read-only, with the source line and the sign-in it needs", () => {
    expect(adapter.tools.map((tool) => tool.name).sort()).toEqual(["get_energy", "get_energy_consumption", "get_invoice_pdf", "get_plan", "get_usage", "list_invoices", "list_lines"]);
    for (const tool of adapter.tools) {
      expect(tool.readOnly, tool.name).toBe(true);
      expect(tool.thirdPartyData, tool.name).toBeUndefined();
      expect(tool.description, tool.name).toMatch(/Data: MásMóvil( Energía)? \((yosoymas|nuevosservicios)\.masmovil\.es\)/);
      expect(tool.description, tool.name).toContain("auth_required");
      expect(tool.descriptions?.["es"], tool.name).toMatch(/Datos: MásMóvil( Energía)? \((yosoymas|nuevosservicios)\.masmovil\.es\)/);
    }
  });
});
