import { describe, expect, it } from "vitest";
import { resolveModules } from "./resolve-modules.js";

/**
 * The image carries no connector, so `pontix serve` has to start with none when
 * a module layer can add them while it runs, and stay a usage error when
 * nothing ever could. A panel file that does not exist keeps the developer's
 * own choice out of the run.
 */
const none = { discover: () => [] as string[] };

describe("resolveModules with nothing installed", () => {
  it("still refuses when there is no module layer", async () => {
    const env = process.env["PONTIX_PANEL_CONFIG"];
    process.env["PONTIX_PANEL_CONFIG"] = "/nonexistent/pontix-panel.json";
    try {
      await expect(resolveModules([], "error", { ...none, layerDir: () => undefined })).rejects.toThrow("No modules installed");
    } finally {
      if (env === undefined) delete process.env["PONTIX_PANEL_CONFIG"];
      else process.env["PONTIX_PANEL_CONFIG"] = env;
    }
  });

  it("starts empty, following the panel, when a module layer exists", async () => {
    const env = process.env["PONTIX_PANEL_CONFIG"];
    process.env["PONTIX_PANEL_CONFIG"] = "/nonexistent/pontix-panel.json";
    try {
      const resolved = await resolveModules([], "error", { ...none, layerDir: () => "/data/modules" });
      expect(resolved.adapters).toEqual([]);
      expect(resolved.enabled).toEqual([]);
      expect(resolved.follow).toBe(true);
    } finally {
      if (env === undefined) delete process.env["PONTIX_PANEL_CONFIG"];
      else process.env["PONTIX_PANEL_CONFIG"] = env;
    }
  });
});
