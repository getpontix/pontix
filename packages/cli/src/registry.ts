import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Adapter, AdapterSession } from "@pontix/core";
import { isIconUrl } from "./adapter-contract.js";

const SCOPE = "@pontix";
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
 * Where a module's entrypoint is, and which of the three sources it came from.
 *
 * `installed` is `@pontix/adapter-<id>` resolved by Node from this CLI;
 * `checkout` is `adapters/<id>` built beside a workspace root; `layer` is a
 * newer copy in the module layer (see `resolveAdapterEntry`).
 */
export interface AdapterEntry {
  readonly source: "installed" | "checkout" | "layer";
  /** Absolute path of the built entrypoint. */
  readonly path: string;
  /** For `layer` only: the version the layer entry was activated at. */
  readonly version?: string;
  /**
   * For `layer` only: the image has no copy of this connector at all, so the
   * layer is the only place it exists. It is what makes a connector installed
   * from the panel different from an update of a baked one: removing it from
   * `active.json` removes it, there is no image copy to fall back to.
   */
  readonly layerOnly?: true;
}

/** The connector is neither installed beside this CLI nor built in the workspace. */
class NotInstalledError extends Error {}

/** A plain release version, `1.2.3`: no prerelease, no build metadata, no range. */
const RELEASE = /^\d+\.\d+\.\d+$/;

/** The environment this module reads; a parameter so tests never touch `process.env`. */
type Env = Readonly<Record<string, string | undefined>>;

/**
 * Where the module layer lives, or `undefined` when there is none.
 *
 * `PONTIX_MODULES_DIR` wins; otherwise `<PONTIX_DATA_DIR>/modules`, which is
 * `/data/modules` in the image. With neither set there is no layer and
 * resolution is exactly what it was before the layer existed.
 */
export function moduleLayerDir(env: Env = process.env): string | undefined {
  const explicit = env.PONTIX_MODULES_DIR;
  if (explicit !== undefined && explicit !== "") return explicit;
  const data = env.PONTIX_DATA_DIR;
  return data !== undefined && data !== "" ? join(data, "modules") : undefined;
}

/**
 * Whether the layer's version replaces the baked copy's.
 *
 * Only a strictly newer layer wins: an image rebuilt with the same or a newer
 * adapter must beat a layer left behind by an older one. Both sides must be
 * plain release versions to be compared. A baked version that cannot be read
 * (`null`) cannot be compared either, and the decision is the conservative one
 * for an explicitly activated layer entry: use the layer. A layer version that
 * is not a release never wins.
 */
export function layerWins(layerVersion: string, bakedVersion: string | null): boolean {
  if (!RELEASE.test(layerVersion)) return false;
  if (bakedVersion === null || !RELEASE.test(bakedVersion)) return bakedVersion === null;
  const layer = layerVersion.split(".").map(Number);
  const baked = bakedVersion.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (layer[i]! !== baked[i]!) return layer[i]! > baked[i]!;
  }
  return false;
}

/**
 * The layer's active entry for `id`, or nothing.
 *
 * Every failure mode is "no entry" and never an error: a missing or corrupt
 * `active.json`, a bad id or version, a directory that is gone, a manifest that
 * disagrees about its name or version, an entrypoint that is missing or that
 * resolves (through `..` or a symlink) outside its version directory. The baked
 * copy must keep loading whatever state the data volume is in.
 */
function layerEntry(id: string, layerDir: string): { path: string; version: string } | undefined {
  try {
    const active = JSON.parse(readFileSync(join(layerDir, "active.json"), "utf8")) as unknown;
    if (typeof active !== "object" || active === null || Array.isArray(active)) return undefined;
    const version = (active as Record<string, unknown>)[id];
    if (typeof version !== "string" || !RELEASE.test(version)) return undefined;

    const dir = realpathSync(join(layerDir, `${ADAPTER_PREFIX}${id}@${version}`));
    // The version directory itself must live in the layer: a link to somewhere
    // else would load code the installer never verified.
    if (dirname(dir) !== realpathSync(layerDir)) return undefined;
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
      main?: unknown;
    };
    if (manifest.name !== `${PACKAGE_PREFIX}${id}` || manifest.version !== version) return undefined;

    const main = typeof manifest.main === "string" ? manifest.main : "dist/index.js";
    const path = realpathSync(resolve(dir, main));
    return path.startsWith(dir + sep) ? { path, version } : undefined;
  } catch {
    return undefined;
  }
}

/** How long after an update the panel keeps offering the way back to the version it replaced. */
export const ROLLBACK_OFFER_DAYS = 7;

/**
 * The one earlier version the layer keeps for `id` (`previous.json`), or nothing.
 *
 * It counts only when the version is a plain release other than the active one
 * and its directory still holds a package of that name and version: the panel
 * offers "back to it" on the strength of this, so a stale record must read as
 * "none" rather than as a link that would be refused. It also reads as none
 * once `ROLLBACK_OFFER_DAYS` have passed since it was kept: the files stay and
 * the API still goes back, only the offer is withdrawn.
 *
 * An entry is `{ "version", "keptAt" }`. The plain string an earlier build
 * wrote counts as kept when the file was last written, so a fresh one is shown.
 * `now` is the clock, in epoch milliseconds, injected by tests.
 */
export function layerPrevious(id: string, layerDir: string, active: string, now: number = Date.now()): string | undefined {
  try {
    const file = join(layerDir, "previous.json");
    const kept = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (typeof kept !== "object" || kept === null || Array.isArray(kept)) return undefined;
    const entry = (kept as Record<string, unknown>)[id];
    let version: unknown;
    let keptAt: number;
    if (typeof entry === "string") {
      version = entry;
      keptAt = statSync(file).mtimeMs;
    } else if (typeof entry === "object" && entry !== null) {
      version = (entry as Record<string, unknown>).version;
      const at = (entry as Record<string, unknown>).keptAt;
      keptAt = typeof at === "string" ? Date.parse(at) : Number.NaN;
      if (Number.isNaN(keptAt)) keptAt = statSync(file).mtimeMs;
    } else {
      return undefined;
    }
    if (typeof version !== "string" || !RELEASE.test(version) || version === active) return undefined;
    // A stamp more than a day ahead (a hand edit, a clock that jumped) would keep the offer up for ever: drop it.
    if (keptAt - now > 86_400_000 || now - keptAt > ROLLBACK_OFFER_DAYS * 86_400_000) return undefined;
    const manifest = JSON.parse(readFileSync(join(layerDir, `${ADAPTER_PREFIX}${id}@${version}`, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    return manifest.name === `${PACKAGE_PREFIX}${id}` && manifest.version === version ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The ids `active.json` names, whether or not they resolve; `undefined` when the
 * file cannot be read right now (corrupt or mid-write), which a caller must not
 * mistake for "nothing is installed". A missing file is an empty layer.
 */
export function layerIds(env: Env = process.env): string[] | undefined {
  const layerDir = moduleLayerDir(env);
  if (layerDir === undefined) return undefined;
  let text: string;
  try {
    text = readFileSync(join(layerDir, "active.json"), "utf8");
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? [] : undefined;
  }
  try {
    const active = JSON.parse(text) as unknown;
    if (typeof active !== "object" || active === null || Array.isArray(active)) return undefined;
    return Object.keys(active).filter((id) => ID.test(id));
  } catch {
    return undefined;
  }
}

/** `version` from the package manifest of the entrypoint (`dist/index.js` layout), if readable. */
function entryVersion(entryPath: string): string | null {
  try {
    const root = dirname(dirname(realpathSync(entryPath)));
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * The command that adds a connector where this CLI will find it.
 *
 * A global npm install (`<prefix>/lib/node_modules/@pontix/cli`, or
 * `<prefix>\\node_modules\\@pontix\\cli` on Windows) needs `npm install -g`:
 * `pnpm add` would put the adapter in some project, where this CLI never looks.
 * Anything else keeps the project-local default.
 */
export function installHint(
  packageName: string,
  from = dirname(fileURLToPath(import.meta.url)),
): string {
  let root: string;
  try {
    root = dirname(realpathSync(from));
  } catch {
    return `pnpm add ${packageName}`;
  }
  const isGlobalNpm = /[\\/](lib|npm)[\\/]node_modules[\\/]@pontix[\\/]cli$/.test(root) && !root.includes(`${sep}.pnpm${sep}`);
  return isGlobalNpm ? `npm install -g ${packageName}` : `pnpm add ${packageName}`;
}

/**
 * Finds a module's entrypoint. The one place that decides where a module is, so
 * that loading it and locating its files beside it (`pontix capture --write`
 * reads `mappers.json` from there) can never disagree.
 *
 * Two places are tried, in this order:
 *
 * 1. `@pontix/adapter-<id>` installed next to this CLI;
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
 * **The module layer** sits above both. `PONTIX_MODULES_DIR` (default
 * `<PONTIX_DATA_DIR>/modules`) may hold `active.json`, `{ "<id>": "<version>" }`,
 * naming a copy of an adapter in `adapter-<id>@<version>/`. For an adapter the
 * image has, it is used only when that version is strictly newer than the baked
 * one (see `layerWins`), so a newer image beats an old layer. For an adapter the
 * image does not have at all, the layer's copy is the only one and is used as
 * it is: that is how the panel adds a connector without a new image. Any defect
 * in the layer falls back to the baked copy silently, or to "not installed" when
 * there is none.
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
  env: Env = process.env,
): AdapterEntry {
  let baked: AdapterEntry | undefined;
  let absent: NotInstalledError | undefined;
  try {
    baked = resolveBakedEntry(id, from);
  } catch (error) {
    // Only an absent package; a broken one is a fault the operator has to see.
    if (!(error instanceof NotInstalledError)) throw error;
    absent = error;
  }
  const layerDir = moduleLayerDir(env);
  const layer = layerDir === undefined ? undefined : layerEntry(id, layerDir);
  if (baked === undefined) {
    if (layer === undefined) throw absent as NotInstalledError;
    return { source: "layer", path: layer.path, version: layer.version, layerOnly: true };
  }
  if (layer !== undefined && layerWins(layer.version, entryVersion(baked.path))) {
    return { source: "layer", path: layer.path, version: layer.version };
  }
  return baked;
}

function resolveBakedEntry(id: string, from: string): AdapterEntry {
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
      throw new NotInstalledError(`Adapter "${id}" is not installed. Try: ${installHint(packageName)}`, { cause });
    }
    return { source: "checkout", path };
  }
}

/**
 * Where a module keeps its definitions, resolved through the module itself.
 *
 * Built on `resolveAdapterEntry` so that `pontix capture --write` finds the
 * file of the same copy `loadAdapter` just ran. A bare `require.resolve` here
 * failed with "Cannot find module" for an adapter that had loaded from the
 * checkout a moment earlier, because only the loader knew about that fallback.
 */
export function adapterMappersPath(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
  env: Env = process.env,
): string {
  const { path: entry } = resolveAdapterEntry(id, from, env);
  // dist/index.js -> ../mappers.json, the layout every adapter uses.
  return join(dirname(dirname(entry)), "mappers.json");
}

/** Where a module's bytes came from, as far as an operator needs to act on it. */
export interface AdapterInstall {
  /** The npm package name, `@pontix/adapter-<id>`. */
  readonly package: string;
  /** `version` from the package's own manifest, or `null` when it cannot be read. */
  readonly version: string | null;
  /**
   * `npm`: a copy a package manager put in `node_modules`, which the registry's
   * newer version can replace. `checkout`: a directory of this repository (a
   * workspace build, or a `node_modules` symlink into one), which is updated by
   * pulling and rebuilding, never by installing a package over it. `layer`: a
   * newer copy from the module layer in the data volume, running instead of the
   * copy baked into the image.
   */
  readonly install: "npm" | "checkout" | "layer";
  /**
   * The directory whose `node_modules` holds the package: where a package
   * manager has to run to replace it. `null` for a checkout, or when the path
   * does not have the shape of a package manager's layout.
   */
  readonly installRoot: string | null;
  /**
   * For `layer` only: the one earlier version the layer still keeps, which the
   * panel can go back to. Absent when none is kept or its files are not intact.
   */
  readonly previousVersion?: string;
  /** For `layer` only: the layer holds the only copy of this connector, so it can be uninstalled from the panel. */
  readonly layerOnly?: true;
  /**
   * `pontix.icon` from the package's own manifest: where the service's official
   * icon lives. Absent when undeclared or not an https raster URL.
   */
  readonly icon?: string;
  /** The package manifest's `description`, trimmed and capped; absent when missing or not a string. */
  readonly description?: string;
  /**
   * `pontix.descriptions`: one short sentence per locale, for the panel's tiles.
   * Only well-formed entries; absent when none remain.
   */
  readonly descriptions?: Readonly<Record<string, string>>;
}

/** What a tile can show; a manifest is another party's text, so it is bounded. */
const DESCRIPTION_MAX = 300;
/** `en`, `es`, `pt-BR`: the shape of a locale a manifest may key a sentence by. */
const LOCALE_KEY = /^[a-z]{2}(-[A-Z]{2})?$/;

/** Locale-keyed sentences from a manifest, dropping each entry that is malformed. */
function readDescriptions(value: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const kept: Record<string, string> = {};
  for (const [locale, text] of Object.entries(value)) {
    if (!LOCALE_KEY.test(locale) || typeof text !== "string") continue;
    const trimmed = text.trim().slice(0, DESCRIPTION_MAX);
    if (trimmed !== "") kept[locale] = trimmed;
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/**
 * The project directory above the `node_modules` that holds a package.
 *
 * pnpm stores a package at `<root>/node_modules/.pnpm/<name>@<v>/node_modules/
 * @pontix/adapter-x`; the project root is the part before the first
 * `node_modules/.pnpm`, since the store's inner `node_modules` is not a project.
 * Everywhere else (npm, yarn, a global prefix) it is the part before the
 * `node_modules/@pontix/adapter-<id>` the path ends with.
 */
export function installRootOf(packageRoot: string, id: string): string | null {
  return installRootOfPackage(packageRoot, `${PACKAGE_PREFIX}${id}`);
}

function installRootOfPackage(packageRoot: string, packageName: string): string | null {
  const store = `${sep}node_modules${sep}.pnpm${sep}`;
  const storeAt = packageRoot.indexOf(store);
  if (storeAt > 0) return packageRoot.slice(0, storeAt);

  const tail = `${sep}node_modules${sep}${packageName.replace("/", sep)}`;
  return packageRoot.endsWith(tail) && packageRoot.length > tail.length
    ? packageRoot.slice(0, packageRoot.length - tail.length)
    : null;
}

/** Where the CLI itself is installed, decided exactly as an adapter's is. */
export interface CliInstall {
  readonly install: "npm" | "checkout";
  readonly installRoot: string | null;
}

/**
 * How this CLI was installed.
 *
 * Adapters are resolved from the CLI's own location, so a connector that is not
 * installed yet has no directory of its own: the only place a package manager
 * can add it so that discovery finds it is the CLI's install root. The panel
 * reads this to know where, and to refuse when the CLI runs from a checkout.
 */
export function describeCliInstall(from = dirname(fileURLToPath(import.meta.url))): CliInstall {
  // dist/ -> the package root.
  const root = dirname(realpathSync(from));
  const install = root.split(sep).includes("node_modules") ? "npm" : "checkout";
  return {
    install,
    installRoot: install === "npm" ? installRootOfPackage(root, "@pontix/cli") : null,
  };
}

/**
 * Package, version and install kind of one module.
 *
 * The kind is decided by where the entrypoint really lives, after symlinks: a
 * package under a `node_modules` directory (pnpm's `.pnpm` store included) was
 * installed from a registry, anything else is a workspace directory. Inside this
 * repository `node_modules/@pontix/adapter-x` is a symlink to `adapters/x`, so
 * judging by the link's location would call a checkout an npm install and offer
 * to overwrite the working tree.
 */
export function describeInstall(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
  env: Env = process.env,
  now: number = Date.now(),
): AdapterInstall {
  const entry = resolveAdapterEntry(id, from, env);
  const real = realpathSync(entry.path);
  // dist/index.js -> the package root, the layout `adapterMappersPath` relies on.
  const root = dirname(dirname(real));

  let version: string | null = null;
  let icon: string | undefined;
  let description: string | undefined;
  let descriptions: Readonly<Record<string, string>> | undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version?: unknown;
      description?: unknown;
      pontix?: { icon?: unknown; descriptions?: unknown } | null;
    };
    if (typeof manifest.description === "string") {
      const trimmed = manifest.description.trim().slice(0, DESCRIPTION_MAX);
      if (trimmed !== "") description = trimmed;
    }
    if (typeof manifest.version === "string") version = manifest.version;
    // The panel downloads this URL, so only the shape the contract allows
    // leaves the CLI: https, raster extension, nothing else.
    const declared = manifest.pontix?.icon;
    if (isIconUrl(declared)) icon = declared as string;
    descriptions = readDescriptions(manifest.pontix?.descriptions);
  } catch {
    /* An unreadable manifest costs the version, not the module. */
  }

  // What only a layer entry has to say: whether the layer is the only copy, and the version kept to go back to.
  let layerFields: { previousVersion?: string; layerOnly?: true } = {};
  if (entry.source === "layer") {
    const layerDir = moduleLayerDir(env);
    const previous = layerDir === undefined || entry.version === undefined ? undefined : layerPrevious(id, layerDir, entry.version, now);
    layerFields = {
      ...(entry.layerOnly === true ? { layerOnly: true as const } : {}),
      ...(previous === undefined ? {} : { previousVersion: previous }),
    };
  }

  const underNodeModules = root.split(sep).includes("node_modules");
  const install =
    entry.source === "layer"
      ? "layer"
      : entry.source === "installed" && underNodeModules
        ? "npm"
        : "checkout";
  return {
    package: `${PACKAGE_PREFIX}${id}`,
    version,
    install,
    installRoot: install === "npm" ? installRootOf(root, id) : null,
    ...layerFields,
    ...(icon === undefined ? {} : { icon }),
    ...(description === undefined ? {} : { description }),
    ...(descriptions === undefined ? {} : { descriptions }),
  };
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
  env: Env = process.env,
): Promise<Adapter<AdapterSession>> {
  return (await loadAdapterEntry(id, from, env)).adapter;
}

/**
 * `loadAdapter`, also saying which entry was imported. The module layer's
 * watcher needs exactly that: what a running server loaded is the baseline it
 * compares later resolutions against, and re-resolving afterwards could name
 * something the server never imported.
 */
export async function loadAdapterEntry(
  id: string,
  from = dirname(fileURLToPath(import.meta.url)),
  env: Env = process.env,
  /**
   * Node keeps a module whose import failed, and rethrows the same error for
   * that URL for the life of the process. A retry of a failed load therefore
   * asks under a different URL, or it could never succeed.
   */
  retry = 0,
): Promise<{ adapter: Adapter<AdapterSession>; entry: AdapterEntry }> {
  const entry = resolveAdapterEntry(id, from, env);
  const origin =
    entry.source === "installed"
      ? `Package ${PACKAGE_PREFIX}${id}`
      : entry.source === "layer"
        ? `Package ${PACKAGE_PREFIX}${id}@${entry.version} (module layer)`
        : entry.path;
  const href = pathToFileURL(entry.path).href;
  const module = (await import(retry > 0 ? `${href}?retry=${retry}` : href)) as { default?: unknown };

  const adapter = module.default;
  if (!isAdapter(adapter)) {
    throw new Error(`${origin} does not default-export a valid adapter`);
  }
  return { adapter, entry };
}

/**
 * Whether resolving `packageName` failed because the package itself is absent.
 *
 * `MODULE_NOT_FOUND` alone cannot say: an installed package whose `main` points
 * at a file that is gone raises the same code. What differs is the specifier
 * Node puts in the message: an absent package reads `Cannot find module
 * '@pontix/adapter-x'`, while a broken entrypoint names the missing file's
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
 * This is what makes one MCP entry serve everything: `pontix serve` with no
 * module named discovers what is available, so adding a service is
 * `pnpm add @pontix/adapter-<id>` — or, in a checkout, building the adapter
 * and nothing else.
 *
 * Two sources, walked with the same upward scan:
 *
 * - `node_modules/@pontix`, which is where a package manager puts an installed
 *   connector, pnpm's symlinked layout included;
 * - `adapters/` beside a workspace root, which is where this project keeps its
 *   own. An adapter that is built there used to be invisible until somebody
 *   also added it to `packages/cli/package.json`, and that second step was pure
 *   friction: the module was on disk, working, and reported as missing.
 *
 * A third source is the module layer, for connectors the panel installed that
 * the image does not bake in. An id found in more than one is listed once.
 * Which copy is then loaded is `loadAdapter`'s decision: the installed one, or
 * the layer's when it is newer (see `resolveAdapterEntry`).
 */
export function discoverAdapterIds(
  from = dirname(fileURLToPath(import.meta.url)),
  env: Env = process.env,
): string[] {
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

  // The module layer's own: a connector the image does not have. Only an entry
  // that would actually load is listed, as with the two sources above.
  const layerDir = moduleLayerDir(env);
  if (layerDir !== undefined) {
    for (const id of layerIds(env) ?? []) {
      if (layerEntry(id, layerDir) !== undefined) found.add(id);
    }
  }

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
  // `@pontix/adapter-template`. Serving it as whatever its directory is called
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
