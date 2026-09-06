import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { ID } from "./config.js";

/**
 * Connector artwork, supplied by whoever has the right to supply it.
 *
 * The panel serves icons from a directory instead of carrying them, and that is
 * a deliberate split. Drawing a service's mark by hand produces a wrong logo;
 * committing someone else's mark into this repository makes a licensing
 * decision on behalf of everyone who clones it. A directory does neither: the
 * person running the panel drops in the assets they are entitled to use, and a
 * connector with no asset falls back to lettering.
 */
const TYPES: ReadonlyMap<string, string> = new Map([
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["webp", "image/webp"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
]);

/** Beyond this an icon is a mistake, not artwork. */
const MAX_ICON_BYTES = 512 * 1024;

export interface Icon {
  readonly path: string;
  readonly contentType: string;
}

/**
 * Finds the icon for one connector, or nothing.
 *
 * The id is checked against the same identifier pattern the rest of the panel
 * uses before it is ever joined to a path. That pattern admits no dot and no
 * separator, so `../` cannot be spelled in it — the traversal is refused by the
 * shape of the input rather than by sanitising it afterwards.
 */
export function findIcon(dir: string, id: string): Icon | undefined {
  if (!ID.test(id)) return undefined;

  for (const [extension, contentType] of TYPES) {
    const path = join(dir, `${id}.${extension}`);
    if (!existsSync(path)) continue;
    const stats = statSync(path);
    if (!stats.isFile() || stats.size > MAX_ICON_BYTES) continue;
    return { path, contentType };
  }
  return undefined;
}

/** The connectors that have artwork, so the page never renders a broken image. */
export function listIcons(dir: string, ids: readonly string[]): string[] {
  return ids.filter((id) => findIcon(dir, id) !== undefined);
}
