import { describe, expect, it, vi } from "vitest";
import { startModuleLayer, type StartedLayer } from "./layer-start.js";

function fake(cleanup: StartedLayer["cleanup"] = async () => ({ removed: ["adapter-a@0.1.0"], dropped: [] })): StartedLayer {
  return { install: vi.fn(), rollback: vi.fn(), cleanup: vi.fn(cleanup) } as unknown as StartedLayer;
}

describe("startModuleLayer", () => {
  it("builds the layer under the data directory, cleans up once and logs the counts", async () => {
    const layer = fake();
    const create = vi.fn(() => layer);
    const log = vi.fn();
    const started = await startModuleLayer({ container: true, env: { PONTIX_DATA_DIR: "/data" }, create, log });

    expect(started).toBe(layer);
    expect(create).toHaveBeenCalledWith({ layerDir: "/data/modules", tufCachePath: "/data/tuf" });
    expect(layer.cleanup).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.join(" ")).toContain("1 stale directories removed");
  });

  it("puts the TUF cache next to the layer when only PONTIX_MODULES_DIR is set", async () => {
    const create = vi.fn(() => fake());
    await startModuleLayer({ container: true, env: { PONTIX_MODULES_DIR: "/srv/mods/modules" }, create, log: vi.fn() });
    expect(create).toHaveBeenCalledWith({ layerDir: "/srv/mods/modules", tufCachePath: "/srv/mods/tuf" });
  });

  it("is off outside a container and with the switch off, and builds nothing", async () => {
    const create = vi.fn(() => fake());
    expect(await startModuleLayer({ container: false, env: { PONTIX_DATA_DIR: "/data" }, create })).toBeUndefined();
    expect(
      await startModuleLayer({ container: true, env: { PONTIX_DATA_DIR: "/data", PONTIX_PANEL_MODULE_UPDATES: "false" }, create }),
    ).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it("says so and stays off when there is no data directory", async () => {
    const log = vi.fn();
    expect(await startModuleLayer({ container: true, env: {}, create: () => fake(), log })).toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
  });

  it("keeps the layer when cleanup fails, and logs why", async () => {
    const layer = fake(async () => {
      throw new Error("disk on fire");
    });
    const log = vi.fn();
    const started = await startModuleLayer({ container: true, env: { PONTIX_DATA_DIR: "/data" }, create: () => layer, log });

    expect(started).toBe(layer);
    expect(log.mock.calls.join(" ")).toContain("disk on fire");
  });
});
