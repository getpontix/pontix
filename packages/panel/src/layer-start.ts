import { dirname, join } from "node:path";
import { ModuleLayer, moduleLayerDir, moduleUpdatesEnabled } from "./module-layer.js";

/** What `startModuleLayer` needs from a layer: the routes' two operations, and the start-up cleanup. */
export type StartedLayer = Pick<ModuleLayer, "install" | "rollback" | "uninstall" | "cleanup">;

export interface StartModuleLayerOptions {
  readonly container: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Builds the layer; tests hand in a fake. */
  readonly create?: (paths: { layerDir: string; tufCachePath: string }) => StartedLayer;
  readonly log?: (line: string) => void;
}

/**
 * The module layer for this panel, or undefined when in-place updates are off.
 *
 * Cleanup runs here, once, before anything is served: it deletes version
 * directories nothing references, which is only safe while no server has
 * loaded code from them yet. A cleanup that fails is logged and the layer is
 * still used, because a stale directory costs disk and nothing else.
 */
export async function startModuleLayer(options: StartModuleLayerOptions): Promise<StartedLayer | undefined> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (!moduleUpdatesEnabled(options.container, env)) return undefined;
  const layerDir = moduleLayerDir(env);
  if (layerDir === undefined) {
    log("pontix-panel: module updates are on but neither PONTIX_DATA_DIR nor PONTIX_MODULES_DIR is set; updating in place is off.");
    return undefined;
  }
  const data = env["PONTIX_DATA_DIR"];
  const tufCachePath = join(data !== undefined && data !== "" ? data : dirname(layerDir), "tuf");
  const layer = (options.create ?? ((paths) => new ModuleLayer(paths)))({ layerDir, tufCachePath });
  try {
    const { removed, dropped } = await layer.cleanup();
    log(`pontix-panel: module layer ready: ${removed.length} stale directories removed, ${dropped.length} entries dropped.`);
  } catch (error) {
    log(`pontix-panel: module layer cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return layer;
}
