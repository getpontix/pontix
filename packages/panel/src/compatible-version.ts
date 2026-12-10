import { satisfiesRange } from "./module-layer.js";
import { compareVersions, type UpdateChecker } from "./updates.js";

/** Why no version could be chosen. Each has its own code and message wherever it is reported. */
export type NoVersionReason = "registry_unavailable" | "no_compatible_version" | "core_unknown";

/** The version to install, or why there is none. */
export type VersionChoice = { readonly ok: true; readonly version: string } | { readonly ok: false; readonly reason: NoVersionReason };

/** What each reason says, in English; the page translates its own copy. */
export const NO_VERSION_MESSAGE: Readonly<Record<NoVersionReason, string>> = {
  registry_unavailable: "The npm registry could not be reached, so no version can be chosen right now. Try again later.",
  no_compatible_version: "No published version of this connector fits this image's @pontix/core: it needs a newer image.",
  core_unknown: "This image's @pontix/core version could not be read, so no connector version can be chosen.",
};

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

export interface CompatibleOptions {
  /** Called once, the first time the image's core turns out to be unknown. */
  readonly warn?: (line: string) => void;
  readonly now?: () => number;
}

/** How long an answer about a published version stays good; an unreachable registry is never remembered. */
const REMEMBER_MS = 5 * 60_000;

/**
 * What the catalogue, the Install button and the start-up install ask for: the
 * newest release of an official connector that fits the image's core, not
 * blindly the registry's `latest`, which may need a newer core than this image
 * carries. The answer is remembered for a few minutes, so the label a page shows
 * and the version its button then installs are the same one.
 */
export function compatibleLatest(
  checker: UpdateChecker,
  coreVersion: string | undefined,
  options: CompatibleOptions = {},
): (id: string) => Promise<VersionChoice> {
  const now = options.now ?? Date.now;
  const remembered = new Map<string, { readonly at: number; readonly choice: VersionChoice }>();
  let warned = false;
  return async (id) => {
    if (coreVersion === undefined) {
      if (!warned) {
        warned = true;
        options.warn?.("pontix-panel: the image's @pontix/core version could not be read, so no connector version can be chosen (core_unknown).");
      }
      return { ok: false, reason: "core_unknown" };
    }
    const known = remembered.get(id);
    if (known !== undefined && now() - known.at < REMEMBER_MS) return known.choice;
    const versions = await checker.versions(`@pontix/adapter-${id}`);
    if (versions === null) return { ok: false, reason: "registry_unavailable" };
    const best = newestCompatible(versions, coreVersion);
    const choice: VersionChoice = best === null ? { ok: false, reason: "no_compatible_version" } : { ok: true, version: best };
    remembered.set(id, { at: now(), choice });
    return choice;
  };
}
