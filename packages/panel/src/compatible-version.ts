import { satisfiesRange } from "./module-layer.js";
import { compareVersions, type UpdateChecker } from "./updates.js";

/**
 * The newest plain release whose `@pontix/core` peer range accepts `coreVersion`,
 * judged with the same `satisfiesRange` the installer applies, so a version
 * picked here is not then refused for fitting the image. A version with no core
 * peer is judged by the installer instead, so it counts as compatible.
 */
export function newestCompatible(
  versions: Readonly<Record<string, { readonly peerDependencies?: unknown }>>,
  coreVersion: string,
): string | null {
  let best: string | null = null;
  for (const [version, manifest] of Object.entries(versions)) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) continue;
    const peers = manifest.peerDependencies;
    const range = typeof peers === "object" && peers !== null ? (peers as Record<string, unknown>)["@pontix/core"] : undefined;
    if (typeof range === "string" && !satisfiesRange(coreVersion, range)) continue;
    if (best === null || (compareVersions(version, best) ?? 0) > 0) best = version;
  }
  return best;
}

/**
 * What the start-up install asks for: the newest release of an official
 * connector that fits the image's core, not blindly the registry's `latest`,
 * which may need a newer core than this image carries. Gives nothing (the
 * caller reports and retries) when the registry cannot be read or no published
 * version fits.
 */
export function compatibleLatest(checker: UpdateChecker, coreVersion: string | undefined): (id: string) => Promise<string | null> {
  return async (id) => {
    if (coreVersion === undefined) return null;
    const versions = await checker.versions(`@pontix/adapter-${id}`);
    return versions === null ? null : newestCompatible(versions, coreVersion);
  };
}
