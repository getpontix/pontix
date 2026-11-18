import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * What a manifest has to look like before it can be published, and why each
 * rule exists.
 *
 * Both were measured on 2026-11-13 by packing an adapter and reading the
 * manifest that came out:
 *
 * | In the repository | What `pnpm pack` publishes |
 * | ----------------- | -------------------------- |
 * | `workspace:*`     | `"0.1.0"` — an exact pin   |
 * | `workspace:^`     | `"^0.1.0"` — a range       |
 *
 * An exact pin is not a stricter version of the same thing. Publish a core
 * bugfix, publish a connector against it, and an operator holding an older CLI
 * installs **two copies of `@pontix/core`**, because two exact requirements
 * cannot both be satisfied by one. Two cores is two zods, and a schema built by
 * one fails every `instanceof` the other makes — the failure
 * `packages/core/src/zod.test.ts` exists to catch, arriving one level up.
 */

/** The workspace protocol spelling a published dependency may use. */
export const REQUIRED_WORKSPACE_PROTOCOL = "workspace:^";

const WORKSPACE_PREFIX = "workspace:";

/** A manifest found in the checkout. */
export interface WorkspaceManifest {
  /** Repository-relative, e.g. `adapters/gcal`. */
  readonly location: string;
  readonly path: string;
  readonly manifest: unknown;
}

function dependencyMap(manifest: unknown, key: string): Record<string, unknown> {
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return {};
  const declared = (manifest as Record<string, unknown>)[key];
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) return {};
  return declared as Record<string, unknown>;
}

/**
 * The `dependencies` and `peerDependencies` entries that use the workspace
 * protocol with any spelling but `workspace:^`. Both are what a consumer sees:
 * a peer range that is an exact pin demands one precise core.
 *
 * `devDependencies` are deliberately not judged. They are never installed by a
 * consumer, so their protocol reaches no one, and `workspace:*` is the honest
 * answer for a developer dependency: always the copy in this checkout.
 */
export function offendingWorkspacePins(manifest: unknown): readonly string[] {
  return [
    ...Object.entries(dependencyMap(manifest, "dependencies")),
    ...Object.entries(dependencyMap(manifest, "peerDependencies")),
  ]
    .filter(
      ([, range]) =>
        typeof range === "string" &&
        range.startsWith(WORKSPACE_PREFIX) &&
        range !== REQUIRED_WORKSPACE_PROTOCOL,
    )
    .map(([name]) => name)
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort();
}

/**
 * Whether a caret over this version expresses a range at all.
 *
 * Semver narrows the caret as the leading zeros accumulate: `^1.2.3` allows any
 * `1.x`, `^0.2.3` allows any `0.2.x`, and `^0.0.3` allows **only** `0.0.3`. So
 * a package left at `0.0.x` publishes an exact pin however the dependency is
 * written, and `workspace:^` on its own would have changed nothing.
 */
export function caretCanRange(version: unknown): boolean {
  if (typeof version !== "string") return false;
  const parts = /^(\d+)\.(\d+)\.\d+/.exec(version);
  if (parts === null) return false;
  return parts[1] !== "0" || parts[2] !== "0";
}

/**
 * Every manifest in the checkout: the root, and each directory under the
 * workspace globs `pnpm-workspace.yaml` declares.
 *
 * The globs are spelled here rather than parsed out of the YAML, which would
 * mean a parser for two lines. `publish-contract.test.ts` reads the file and
 * fails if it ever says something this does not cover, so the duplication
 * cannot drift silently.
 */
export const WORKSPACE_DIRECTORIES: readonly string[] = ["packages", "adapters"];

export function workspaceManifests(root: string): readonly WorkspaceManifest[] {
  const found: WorkspaceManifest[] = [];

  const read = (location: string): void => {
    const path = join(root, location, "package.json");
    try {
      found.push({ location, path, manifest: JSON.parse(readFileSync(path, "utf8")) });
    } catch {
      // A directory with no readable manifest is not a package. `adapters/duin`
      // is exactly that — stale build output with no source — and a publish
      // check is the wrong place to report it.
    }
  };

  read(".");
  for (const directory of WORKSPACE_DIRECTORIES) {
    let entries: readonly string[];
    try {
      entries = readdirSync(join(root, directory)).sort();
    } catch {
      continue;
    }
    for (const name of entries) read(`${directory}/${name}`);
  }

  return found;
}
