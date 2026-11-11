import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Adapter, AdapterSession } from "@conduit/core";

const SCOPE = "@conduit";
const ADAPTER_PREFIX = "adapter-";
const PACKAGE_PREFIX = `${SCOPE}/${ADAPTER_PREFIX}`;

/**
 * What a module id may be, and nothing else.
 *
 * The same shape the panel and the secret store already enforce, restated here
 * rather than shared because neither exports it and this package must not
 * depend on a web interface. It earns its keep now that an id reaches `join`:
 * `../../..` resolved against the adapters directory would load whatever it
 * pointed at, so nothing a caller can name is joined to a path before this.
 */
const ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Where a module's entrypoint is, and which of the two sources it came from.
 *
 * `installed` is `@conduit/adapter-<id>` resolved by Node from this CLI;
 * `checkout` is `adapters/<id>` built beside a workspace root.
 */
export interface AdapterEntry {
  readonly source: "installed" | "checkout";
  /** Absolute path of the built entrypoint. */
  readonly path: string;
}

/**
 * Finds a module's entrypoint. The one place that decides where a module is, so
 * that loading it and locating its files beside it (`conduit capture --write`
 * reads `mappers.json` from there) can never disagree.
 *
 * Two places are tried, in this order:
 *
 * 1. `@conduit/adapter-<id>` installed next to this CLI;
 * 2. `adapters/<id>` built inside the workspace this CLI runs from.
 *
 * **The installed package wins**, and the order is not arbitrary. An installed
 * copy is one somebody asked for by name, resolved by Node through the
 * package's own layout — pnpm's symlink farm included. The checkout is a
 * fallback for the adapter that exists but was never added anywhere, so adding
 * it cannot change how anything already installed resolves. Inside this
 * workspace the two are the same bytes, because the installed copy *is* a
 * symlink to the checkout; the rule matters only where they could differ, and
 * there the deliberate install should win.
 *
 * Only an absent package falls through to the checkout. A package that is
 * installed but whose entrypoint cannot be resolved (a `main` pointing at a
 * file that is gone, an `exports` map that does not offer this entry) is a fault
 * the operator has to see: resolving it to the checkout instead would run
 * different bytes from the ones they installed, and make a broken connector look
 * like a working one. Resolution is CommonJS-style (`require.resolve`), which
 * honours `main` and `exports` but reads the `require` condition; every adapter
 * here declares `main` only. An ESM-only `exports` map would fail closed here as
 * an error rather than being mistaken for an absent package.
 */
export function resolveAdapterEntry(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
): AdapterEntry {
  if (!ID.test(id)) {
    throw new Error(
      `"${id}" is not a module id. Ids are lowercase letters, digits and hyphens, e.g. mercadona.`,
    );
  }

  const packageName = `${PACKAGE_PREFIX}${id}`;
  try {
    // From this file, not from `from`: Node resolves a bare specifier starting
    // at the importing module, and `from` only steers the checkout scan.
    return { source: "installed", path: createRequire(import.meta.url).resolve(packageName) };
  } catch (cause) {
    if (!isPackageAbsent(cause, packageName)) throw cause;
    const path = builtAdapters(from).get(id);
    if (path === undefined) {
      throw new Error(`Adapter "${id}" is not installed. Try: pnpm add ${packageName}`, { cause });
    }
    return { source: "checkout", path };
  }
}

/**
 * Where a module keeps its definitions, resolved through the module itself.
 *
 * Built on `resolveAdapterEntry` so that `conduit capture --write` finds the
 * file of the same copy `loadAdapter` just ran. A bare `require.resolve` here
 * failed with "Cannot find module" for an adapter that had loaded from the
 * checkout a moment earlier, because only the loader knew about that fallback.
 */
export function adapterMappersPath(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
): string {
  const { path: entry } = resolveAdapterEntry(id, from);
  // dist/index.js -> ../mappers.json, the layout every adapter uses.
  return join(dirname(dirname(entry)), "mappers.json");
}

/**
 * Adapters are loaded by package name at runtime rather than imported
 * statically: installing a connector must not require rebuilding the CLI,
 * and a broken adapter must not stop the others from loading. Where each one is
 * comes from `resolveAdapterEntry`.
 */
export async function loadAdapter(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
): Promise<Adapter<AdapterSession>> {
  const entry = resolveAdapterEntry(id, from);
  const origin = entry.source === "installed" ? `Package ${PACKAGE_PREFIX}${id}` : entry.path;
  const module = (await import(pathToFileURL(entry.path).href)) as { default?: unknown };

  const adapter = module.default;
  if (!isAdapter(adapter)) {
    throw new Error(`${origin} does not default-export a valid adapter`);
  }
  return adapter;
}

/**
 * Whether resolving `packageName` failed because the package itself is absent.
 *
 * `MODULE_NOT_FOUND` alone cannot say: an installed package whose `main` points
 * at a file that is gone raises the same code. What differs is the specifier
 * Node puts in the message: an absent package reads `Cannot find module
 * '@conduit/adapter-x'`, while a broken entrypoint names the missing file's
 * absolute path instead.
 *
 * The message is not a documented contract, so the check fails closed: if Node
 * ever words it differently the error propagates rather than hiding a broken
 * install, and the registry tests that plant an absent and a broken package will
 * say so.
 */
function isPackageAbsent(error: unknown, packageName: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === "MODULE_NOT_FOUND" &&
    typeof message === "string" &&
    message.startsWith(`Cannot find module '${packageName}'`)
  );
}

function isAdapter(value: unknown): value is Adapter<AdapterSession> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Adapter<AdapterSession>>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.createSession === "function" &&
    Array.isArray(candidate.tools)
  );
}

/**
 * Lists the modules this CLI can load.
 *
 * This is what makes one MCP entry serve everything: `conduit serve` with no
 * module named discovers what is available, so adding a service is
 * `pnpm add @conduit/adapter-<id>` — or, in a checkout, building the adapter
 * and nothing else.
 *
 * Two sources, walked with the same upward scan:
 *
 * - `node_modules/@conduit`, which is where a package manager puts an installed
 *   connector, pnpm's symlinked layout included;
 * - `adapters/` beside a workspace root, which is where this project keeps its
 *   own. An adapter that is built there used to be invisible until somebody
 *   also added it to `packages/cli/package.json`, and that second step was pure
 *   friction: the module was on disk, working, and reported as missing.
 *
 * An id found in both is listed once. Which copy is then loaded is
 * `loadAdapter`'s decision, and it is the installed one.
 */
export function discoverAdapterIds(from = dirname(fileURLToPath(import.meta.url))): string[] {
  const found = new Set<string>();

  for (const dir of ancestors(from)) {
    const scope = join(dir, "node_modules", SCOPE);
    if (!existsSync(scope)) continue;
    for (const entry of readdirSync(scope)) {
      if (!entry.startsWith(ADAPTER_PREFIX)) continue;
      // npm accepts package names this project does not: a dot, an underscore,
      // a leading digit, anything past forty characters. Listing one would
      // offer a module that `loadAdapter` then refuses by this very rule, so
      // discovery applies it too rather than disagreeing about what exists.
      const id = entry.slice(ADAPTER_PREFIX.length);
      if (ID.test(id)) found.add(id);
    }
  }

  for (const id of builtAdapters(from).keys()) found.add(id);

  return [...found].sort();
}

/**
 * The adapters built under an `adapters/` directory, by id, entrypoint first.
 *
 * Keyed by the directory name, which is checked against `ID` before anything is
 * joined to it — so the ids handed back came off disk and a caller's string is
 * only ever compared against them, never turned into a path.
 *
 * Nothing here reports a problem. A directory that is not a package, a manifest
 * that is not JSON, an adapter nobody built: each costs that entry and the rest
 * of the scan continues, because one malformed connector must not decide
 * whether the others can be served.
 */
function builtAdapters(from: string): Map<string, string> {
  const found = new Map<string, string>();

  for (const dir of ancestors(from)) {
    // Beside a workspace root, not anywhere an `adapters` directory happens to
    // exist: without the manifest next to it, a walk that reached a home
    // directory would adopt somebody else's unrelated folder of the same name.
    if (!existsSync(join(dir, "package.json"))) continue;

    const adapters = join(dir, "adapters");
    let entries: readonly string[];
    try {
      entries = readdirSync(adapters);
    } catch {
      continue;
    }

    for (const name of entries) {
      // The scaffold lives at `adapters/_template`, and the leading underscore
      // that marks it as not-a-connector is exactly what this rejects.
      if (!ID.test(name) || found.has(name)) continue;
      const entry = builtEntrypoint(join(adapters, name), name);
      if (entry !== undefined) found.set(name, entry);
    }
  }

  return found;
}

/** The built entrypoint of one adapter directory, or nothing at all. */
function builtEntrypoint(dir: string, id: string): string | undefined {
  let manifest: { name?: unknown; main?: unknown };
  try {
    manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as typeof manifest;
  } catch {
    return undefined;
  }

  // A copy of the scaffold that was never renamed still calls itself
  // `@conduit/adapter-template`. Serving it as whatever its directory is called
  // would hand every tool a prefix the adapter does not answer to, so the two
  // names have to agree before either is believed.
  if (manifest.name !== `${PACKAGE_PREFIX}${id}`) return undefined;

  const main = typeof manifest.main === "string" ? manifest.main : "./dist/index.js";
  const entry = resolve(dir, main);
  // Built or not is the whole question. Listing an adapter whose sources exist
  // and whose `dist` does not promises a module that fails at `serve`, which is
  // a worse answer than not mentioning it.
  return existsSync(entry) ? entry : undefined;
}

/** Each directory from `from` up to the filesystem root, nearest first. */
function* ancestors(from: string): Generator<string> {
  let dir = from;
  for (;;) {
    yield dir;
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
