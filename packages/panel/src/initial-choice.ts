import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ID, inspectConfig, writeConfig } from "./config.js";

/**
 * Records the operator's choice once, the first time the panel starts without
 * one.
 *
 * With no `panel.json`, `pontix serve` has no choice to follow and falls back to
 * serving whatever is installed outside the module layer. The image carries no
 * connector, so that fallback is empty, and a connector installed later would
 * either never start or, if the fallback served the layer, start switched on
 * without anyone asking. Writing the choice once, set to the connectors the
 * layer holds right now, hands everything after it to the ordinary rules: it
 * is a recorded choice, so a connector installed later starts switched off
 * until it is enabled.
 *
 * Only when the file is missing: an existing file, even an unreadable one, is
 * the operator's and is left alone, so this runs at most once per volume.
 * Returns the ids recorded, or null when nothing was written.
 */
export function recordInitialChoice(configPath: string, layerDir: string): readonly string[] | null {
  if (inspectConfig(configPath).state !== "missing") return null;
  const ids = layerIds(layerDir);
  writeConfig(configPath, { enabled: ids });
  return ids;
}

/** The ids `active.json` names, plain ids only; none when the file is absent or unreadable. */
function layerIds(layerDir: string): string[] {
  try {
    const active: unknown = JSON.parse(readFileSync(join(layerDir, "active.json"), "utf8"));
    if (typeof active !== "object" || active === null || Array.isArray(active)) return [];
    return Object.keys(active).filter((id) => ID.test(id)).sort();
  } catch {
    return [];
  }
}
