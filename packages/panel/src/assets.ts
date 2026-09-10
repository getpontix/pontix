import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Finding and serving the panel's browser code.
 *
 * The page loads its script from this server rather than carrying it inline,
 * which is what lets the Content-Security Policy say `script-src 'self'`. The
 * cost is that the files have to be found on disk, and where they are depends
 * on whether the panel is running from `dist` or from source under a test
 * runner — so it is looked up rather than assumed.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** One path segment of the browser bundle, and at most one directory of them. */
const ASSET = /^(?:[a-z0-9-]+\/)?[a-z0-9-]+\.js$/;

/**
 * The directory holding the compiled browser modules.
 *
 * Built, that is `dist/web` beside this file. Under a test runner this file is
 * `src/assets.ts`, and `src/web` holds TypeScript a browser cannot read — so
 * the built copy one level up is used instead. Both are checked for `main.js`
 * rather than for the directory: an empty `dist/web` from an interrupted build
 * would otherwise be chosen and serve nothing.
 */
export function defaultWebDir(here: string = HERE): string {
  const candidates = [join(here, "web"), join(here, "..", "dist", "web")];
  return candidates.find((path) => existsSync(join(path, "main.js"))) ?? candidates[0]!;
}

/**
 * The file a request for `/app/...` names, or undefined.
 *
 * Two checks, and both are load-bearing: the name has to look like one of ours,
 * and the resolved path has to still be inside the directory. The pattern alone
 * would be enough today, but a path check that does not depend on a regexp
 * staying correct is what keeps `..` out of it tomorrow.
 */
export function resolveAsset(webDir: string, name: string): string | undefined {
  if (!ASSET.test(name)) return undefined;

  const file = resolve(webDir, name);
  const inside = relative(resolve(webDir), file);
  if (inside === "" || inside.startsWith("..") || inside.startsWith(`${sep}..`)) return undefined;
  return existsSync(file) ? file : undefined;
}
