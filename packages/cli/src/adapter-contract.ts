import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * What an adapter is allowed to depend on, and the reason the list is this
 * short.
 *
 * An adapter is arbitrary code loaded into the operator's process, beside every
 * other adapter's credentials. conduit is meant to accept connectors written by
 * people the operator has never met, so installing one must not also mean
 * installing whatever that author chose to depend on: a third party does not
 * need to write `fetch` in their adapter, only to declare a dependency that
 * does.
 *
 * Core therefore hands over everything an adapter may use, `zod` included — see
 * `packages/core/src/zod.ts`. That leaves reviewing a connector a question
 * about one package rather than about a dependency tree.
 *
 * **The rule only moves one way.** Loosening it later breaks nobody; tightening
 * it later breaks everyone who already installed a plugin. When a connector
 * genuinely needs a library, the answer is to add it to core deliberately, or
 * to widen this list on purpose — never to let one adapter bring its own.
 */
export const ALLOWED_ADAPTER_DEPENDENCIES: readonly string[] = ["@conduit/core"];

/**
 * The runtime dependencies a manifest declares that the contract does not allow.
 *
 * Only `dependencies` is judged. `devDependencies` never reaches the operator's
 * process — it is what the adapter's own tests and build need — and policing it
 * would forbid an adapter from having tests at all.
 *
 * Anything that is not a dependency map reads as declaring nothing. That is the
 * safe direction here: this answers "what is forbidden", and a malformed
 * manifest is caught by the loader, which has to resolve an entrypoint from it.
 */
export function offendingDependencies(manifest: unknown): readonly string[] {
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return [];
  const declared = (manifest as { dependencies?: unknown }).dependencies;
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) return [];

  return Object.keys(declared)
    .filter((name) => !ALLOWED_ADAPTER_DEPENDENCIES.includes(name))
    .sort();
}

/** One adapter directory and the manifest found in it, if there was one. */
export interface AdapterManifest {
  /** The directory name under `adapters/`, `_template` included. */
  readonly directory: string;
  readonly path: string;
  readonly manifest: unknown;
}

/**
 * Every adapter manifest in a checkout, `_template` among them.
 *
 * Deliberately not `registry.ts`'s scan, which rejects the leading underscore
 * because `_template` is not a connector to serve. Here it is the single most
 * important directory: it is what somebody copies to start, so a dependency
 * left in it propagates into every connector written afterwards.
 *
 * A directory with no readable `package.json` is skipped rather than failed.
 * `adapters/duin` is exactly that — stale `dist` and `node_modules` with no
 * source — and a contract check is the wrong place to report it.
 */
export function adapterManifests(adaptersDir: string): readonly AdapterManifest[] {
  const found: AdapterManifest[] = [];

  for (const directory of readdirSync(adaptersDir).sort()) {
    const path = join(adaptersDir, directory, "package.json");
    let manifest: unknown;
    try {
      manifest = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    found.push({ directory, path, manifest });
  }

  return found;
}

/**
 * The workspace root above a starting directory, found by the file that only a
 * pnpm workspace root has. Returns nothing rather than guessing, so a caller
 * outside a checkout gets an answerable result instead of somebody else's
 * directory of the same name.
 */
export function workspaceRoot(from: string): string | undefined {
  let dir = from;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
