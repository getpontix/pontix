/**
 * The installer for the module layer: puts a verified official connector into
 * the data volume so a container can run it without a new image. It is either a
 * newer version of a connector the image bakes in, or a connector the image does
 * not have at all (an install of a new one); both go through the same checks.
 *
 * What the CLI reads (see `packages/cli/src/registry.ts`):
 *
 * - `<layer>/active.json`, `{ "<id>": "<version>" }`;
 * - `<layer>/adapter-<id>@<version>/`, a real directory holding the package.
 *
 * What this module guarantees before a byte is activated, in order:
 *
 * 1. Only `@pontix/adapter-<id>` at a plain release is ever asked for; no name
 *    or URL comes from a caller.
 * 2. The registry's manifest names a sha512 `integrity` and a tarball on the
 *    registry's own origin.
 * 3. The version carries a Sigstore-signed SLSA provenance statement whose
 *    signer is this project's release workflow on `main`, whose subject is
 *    that package and whose digest is that `integrity`. Without one, nothing
 *    installs (fail closed).
 * 4. The tarball is downloaded once, into memory, its sha512 compared with the
 *    attested `integrity`, and extracted from those same bytes by a reader that
 *    refuses links, devices, absolute paths and traversal.
 * 5. The package fits the image: its `@pontix/core` peer range accepts the
 *    image's core and it brings no dependency the image does not already carry
 *    at the exact same version. A connector the image does not bake in has no
 *    copy to vouch for a library, so it may bring none (only `@pontix/core`).
 * 6. No script of the package is ever run, and no second copy of core exists:
 *    the version directory links the image's own.
 *
 * Every refusal is a `LayerRefusal` with a code and a message for the operator,
 * and leaves nothing behind: work happens in `.tmp-*` and is renamed into place
 * only once everything above held.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { ID } from "./config.js";
import { OFFICIAL_PACKAGE, REGISTRY, compareVersions } from "./updates.js";

/** Why an install was refused. Stable: the page keys its message on it. */
export type RefusalCode =
  | "not_official"
  | "bad_version"
  | "not_newer"
  | "no_provenance"
  | "provenance_invalid"
  | "verifier_unavailable"
  | "identity_mismatch"
  | "integrity_mismatch"
  | "unsafe_archive"
  | "invalid_package"
  | "core_incompatible"
  | "dependency_changed"
  | "layer_only_dependency"
  | "too_large"
  | "has_image_copy"
  | "not_installed"
  | "network"
  | "io";

export class LayerRefusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.name = "LayerRefusal";
    this.code = code;
  }
}

/**
 * The signer every installed version must have. Observed on the real
 * certificate of `@pontix/adapter-wallapop@0.5.0`: the SAN is the URI
 * `https://github.com/getpontix/pontix/.github/workflows/release.yml@refs/heads/main`
 * and the issuer extension is the GitHub Actions OIDC issuer.
 */
export const CERTIFICATE_ISSUER = "https://token.actions.githubusercontent.com";
export const CERTIFICATE_IDENTITY =
  "^https://github\\.com/getpontix/pontix/\\.github/workflows/release\\.yml@refs/heads/main$";

const WORKFLOW = {
  repository: "https://github.com/getpontix/pontix",
  path: ".github/workflows/release.yml",
  ref: "refs/heads/main",
} as const;

const SLSA_PROVENANCE = "https://slsa.dev/provenance/v1";
const IN_TOTO_PAYLOAD = "application/vnd.in-toto+json";
const SCOPE = "@pontix/adapter-";
const ADAPTER_PREFIX = "adapter-";
const RELEASE = /^\d+\.\d+\.\d+$/;
const SHA512_INTEGRITY = /^sha512-([A-Za-z0-9+/]{86}==)$/;

const MAX_TARBALL_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = 5_000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/**
 * The libraries a named adapter may bring, as `packages/cli/src/adapter-contract.ts`
 * allows. The panel does not depend on the CLI, so the rule is repeated here;
 * the contract's reasons for each entry live there.
 */
const ADAPTER_DEPENDENCY_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
  telegram: ["@mtcute/node"],
};

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

// ---------------------------------------------------------------------------
// Off switch
// ---------------------------------------------------------------------------

/**
 * Whether the panel may install connector updates into the module layer.
 *
 * On by default in a container, the only place the layer is needed; off
 * anywhere else (a host install updates through npm), and `false` turns it off
 * in a container too. Wiring it into the routes is the caller's job.
 */
export function moduleUpdatesEnabled(
  container: boolean,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (!container) return false;
  return env["PONTIX_PANEL_MODULE_UPDATES"]?.trim().toLowerCase() !== "false";
}

/** Where the layer lives, matching the CLI: `PONTIX_MODULES_DIR`, else `<PONTIX_DATA_DIR>/modules`. */
export function moduleLayerDir(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const explicit = env["PONTIX_MODULES_DIR"];
  if (explicit !== undefined && explicit !== "") return explicit;
  const data = env["PONTIX_DATA_DIR"];
  return data !== undefined && data !== "" ? join(data, "modules") : undefined;
}

// ---------------------------------------------------------------------------
// Provenance verifier
// ---------------------------------------------------------------------------

/**
 * Checks a Sigstore bundle's signature, certificate chain, transparency log
 * entry and signer identity. Resolves when the bundle is trusted; throws
 * `LayerRefusal("identity_mismatch")` for a valid bundle from the wrong signer,
 * `LayerRefusal("network")` when trust roots could not be fetched,
 * `LayerRefusal("io")` when the TUF cache directory is not writable,
 * `LayerRefusal("verifier_unavailable")` when the `sigstore` package itself
 * cannot be loaded, and `LayerRefusal("provenance_invalid")` for anything else.
 *
 * An interface so tests inject a fake; `sigstoreVerifier` is the real one.
 */
export interface ProvenanceVerifier {
  verify(bundle: unknown): Promise<void>;
}

/** The part of the `sigstore` package the verifier uses. Tests inject a fake. */
export interface SigstoreModule {
  readonly verify: (bundle: never, options: Record<string, unknown>) => Promise<unknown>;
  readonly PolicyError?: unknown;
  readonly TUFError?: unknown;
}

const FILESYSTEM_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR", "ENOSPC"]);

function isFilesystemError(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 4; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && FILESYSTEM_CODES.has(code)) return true;
    current = current.cause;
  }
  return false;
}

/** `instanceof` against an export that may be missing in this version of the package. */
function isInstance(error: unknown, constructor: unknown): boolean {
  return typeof constructor === "function" && error instanceof (constructor as new (...args: never[]) => unknown);
}

function refusalFor(error: unknown, sigstore: SigstoreModule): LayerRefusal {
  if (error instanceof LayerRefusal) return error;
  if (isInstance(error, sigstore.PolicyError)) {
    return new LayerRefusal("identity_mismatch", "The provenance was signed by someone other than this project's release workflow.");
  }
  if (isFilesystemError(error)) {
    return new LayerRefusal("io", "The signing trust root cache could not be written; the data volume must be writable.");
  }
  if (isInstance(error, sigstore.TUFError)) {
    return new LayerRefusal("network", "Could not fetch the signing trust roots to verify the release.");
  }
  return new LayerRefusal("provenance_invalid", "The release's provenance did not verify.");
}

/**
 * The real verifier, on the `sigstore` package, with the issuer and SAN pinned.
 * The trusted root is fetched through TUF into `tufCachePath`, which must be a
 * writable directory: the image's root filesystem is not. `load` defaults to
 * importing `sigstore`; tests inject a fake module.
 */
export function sigstoreVerifier(
  tufCachePath: string,
  load: () => Promise<SigstoreModule> = () => import("sigstore") as unknown as Promise<SigstoreModule>,
): ProvenanceVerifier {
  return {
    async verify(bundle) {
      let sigstore: SigstoreModule;
      try {
        sigstore = await load();
        if (typeof sigstore.verify !== "function") throw new Error("no verify");
      } catch {
        throw new LayerRefusal("verifier_unavailable", "The signature verifier could not be loaded, so nothing can be installed.");
      }
      try {
        await mkdir(tufCachePath, { recursive: true });
      } catch {
        throw new LayerRefusal("io", "The signing trust root cache could not be created; the data volume must be writable.");
      }
      try {
        await sigstore.verify(bundle as never, {
          certificateIssuer: CERTIFICATE_ISSUER,
          certificateIdentityURI: CERTIFICATE_IDENTITY,
          tufCachePath,
          timeout: 15_000,
        });
      } catch (error) {
        throw refusalFor(error, sigstore);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Version ranges (just enough for a `@pontix/core` peer)
// ---------------------------------------------------------------------------

type Triple = readonly [number, number, number];

function parseTriple(text: string): Triple | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

const text = (triple: Triple): string => triple.join(".");

/** `>=lower <upper` for a caret or tilde range, or undefined when it is not one this reads. */
function expandRange(operator: "^" | "~", base: string): readonly string[] | undefined {
  const triple = parseTriple(base);
  if (triple === undefined) return undefined;
  const [major, minor, patch] = triple;
  let upper: Triple;
  if (operator === "~") upper = [major, minor + 1, 0];
  else if (major > 0) upper = [major + 1, 0, 0];
  else if (minor > 0) upper = [0, minor + 1, 0];
  else upper = [0, 0, patch + 1];
  return [`>=${text(triple)}`, `<${text(upper)}`];
}

/**
 * Whether `version` satisfies `range`, for the shapes a peer range takes:
 * exact, `^`, `~`, comparators (`>=`, `>`, `<=`, `<`) joined by spaces, and
 * alternatives joined by `||`. Anything it does not read is "no": refusing is
 * the safe answer for a range this installer cannot judge.
 */
export function satisfiesRange(version: string, range: string): boolean {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return false;
  return range.split("||").some((alternative) => {
    const parts = alternative.trim().split(/\s+/).filter((part) => part !== "");
    if (parts.length === 0) return false;
    const comparators: string[] = [];
    for (const part of parts) {
      const sugar = /^([\^~])(\d+\.\d+\.\d+)$/.exec(part);
      if (sugar !== null) {
        const expanded = expandRange(sugar[1] as "^" | "~", sugar[2] as string);
        if (expanded === undefined) return false;
        comparators.push(...expanded);
      } else {
        comparators.push(part);
      }
    }
    return comparators.every((comparator) => {
      const match = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(comparator);
      if (match === null) return false;
      const order = compareVersions(version, match[2] as string);
      if (order === null) return false;
      switch (match[1]) {
        case ">=":
          return order >= 0;
        case ">":
          return order > 0;
        case "<=":
          return order <= 0;
        case "<":
          return order < 0;
        default:
          return order === 0;
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Tar reading
// ---------------------------------------------------------------------------

interface TarFile {
  /** Path relative to the package root, with `/` separators. */
  readonly path: string;
  readonly data: Buffer;
}

const unsafe = (reason: string): LayerRefusal => new LayerRefusal("unsafe_archive", `The package archive is not safe to unpack: ${reason}.`);

function readString(block: Buffer, from: number, length: number): string {
  const slice = block.subarray(from, from + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf8");
}

function readOctal(block: Buffer, from: number, length: number): number {
  const slice = block.subarray(from, from + length);
  // A set high bit is GNU's base-256 size: for files this large the archive is not ours to read.
  if ((slice[0] ?? 0) & 0x80) throw unsafe("an entry uses a binary size field");
  const digits = readString(block, from, length).trim();
  if (digits === "") return 0;
  if (!/^[0-7]+$/.test(digits)) throw unsafe("a header holds a malformed number");
  return Number.parseInt(digits, 8);
}

function pathOf(raw: string): string | null {
  if (raw === "" || raw.includes("\0") || raw.includes("\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw unsafe(`"${raw}" is not a relative path`);
  }
  const segments = raw.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw unsafe(`"${raw}" climbs out of the package`);
  if (segments[0] !== "package") throw unsafe(`"${raw}" is outside the package/ prefix`);
  const rest = segments.slice(1);
  if (rest.length === 0) return null;
  // The installer builds node_modules itself; an archive's own would be code nobody linked.
  if (rest[0] === "node_modules") throw unsafe(`"${raw}" brings its own node_modules`);
  return rest.join("/");
}

function paxPath(data: Buffer): string | undefined {
  let offset = 0;
  let found: string | undefined;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("utf8"), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) throw unsafe("a pax header is malformed");
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals !== -1 && record.slice(0, equals) === "path") found = record.slice(equals + 1);
    offset += length;
  }
  return found;
}

/**
 * The regular files of a gzipped tar, or a refusal.
 *
 * Accepts files and directories only. A symlink, hardlink, device, FIFO or any
 * other type, an absolute or `..` path, and anything outside `package/` is
 * refused for the whole archive rather than skipped: an archive that tries is
 * not one to extract the rest of.
 */
export function readPackageTarball(tgz: Buffer): readonly TarFile[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
      throw new LayerRefusal("too_large", "The package unpacks to more than the installer accepts.");
    }
    throw unsafe("it is not a gzip stream");
  }

  const files: TarFile[] = [];
  let offset = 0;
  let longName: string | undefined;
  let paxName: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;

    // The checksum is the sum of the header's bytes with its own field read as spaces.
    let sum = 0;
    for (let index = 0; index < 512; index += 1) sum += index >= 148 && index < 156 ? 0x20 : (header[index] as number);
    if (sum !== readOctal(header, 148, 8)) throw unsafe("a header checksum does not match");

    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] as number);
    const dataStart = offset + 512;
    if (dataStart + size > tar.length) throw unsafe("the archive is truncated");
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === "x") {
      paxName = paxPath(data) ?? paxName;
      continue;
    }
    if (type === "g") continue;
    if (type === "L") {
      longName = readString(data, 0, data.length);
      continue;
    }

    const prefix = readString(header, 345, 155);
    const name = readString(header, 0, 100);
    const raw = paxName ?? longName ?? (prefix === "" ? name : `${prefix}/${name}`);
    paxName = undefined;
    longName = undefined;

    if (type !== "0" && type !== "\0" && type !== "5") {
      throw unsafe(`"${raw}" is a link, device or other special entry`);
    }
    const path = pathOf(raw);
    if (path === null || type === "5") {
      if (path !== null && size !== 0) throw unsafe("a directory has content");
      continue;
    }
    files.push({ path, data: Buffer.from(data) });
    if (files.length > MAX_ENTRIES) throw new LayerRefusal("too_large", "The package holds more files than the installer accepts.");
  }
  if (files.length === 0) throw unsafe("it holds no files");
  return files;
}

// ---------------------------------------------------------------------------
// The installer
// ---------------------------------------------------------------------------

/** A package directory the image carries, found by walking up from `from` through `node_modules`. */
function findPackageDir(from: string, name: string): string | undefined {
  let dir: string;
  try {
    dir = realpathSync(from);
  } catch {
    return undefined;
  }
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function readManifestSync(directory: string): { name?: unknown; version?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
  } catch {
    return undefined;
  }
}

export interface ModuleLayerOptions {
  /** The layer directory: `active.json` and the version directories live here. */
  readonly layerDir: string;
  /** Where the TUF cache of the signing trust roots lives. Must be writable. */
  readonly tufCachePath: string;
  /** Defaults to the global `fetch`. Injected by tests so none touches a network. */
  readonly fetch?: typeof fetch;
  readonly registry?: string;
  /** Defaults to `sigstoreVerifier(tufCachePath)`. */
  readonly verifier?: ProvenanceVerifier;
  /** The image's `@pontix/core` package directory. Defaults to the one this panel resolves. */
  readonly imageCoreDir?: string;
  /** The image's baked directory for an adapter, or undefined when it has none. */
  readonly bakedAdapterDir?: (id: string) => string | undefined;
  readonly timeoutMs?: number;
  readonly maxTarballBytes?: number;
}

export interface InstallRequest {
  /** An official connector id, `wallapop`. Never a package name. */
  readonly id: string;
  /** A plain release, `1.2.3`. */
  readonly version: string;
}

export interface InstallResult {
  readonly id: string;
  readonly version: string;
  /** The version `active.json` held for this id before, if any. */
  readonly previous: string | null;
  readonly path: string;
}

export interface CleanupResult {
  /** Version directories and temp directories deleted. */
  readonly removed: readonly string[];
  /** `active.json` entries dropped because the image is at least as new. */
  readonly dropped: readonly string[];
}

interface Statement {
  readonly subject?: readonly { name?: unknown; digest?: Record<string, unknown> }[];
  readonly predicateType?: unknown;
  readonly predicate?: {
    buildDefinition?: { externalParameters?: { workflow?: { repository?: unknown; path?: unknown; ref?: unknown } } };
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ModuleLayer {
  readonly #layer: string;
  readonly #tuf: string;
  readonly #fetch: typeof fetch;
  readonly #registry: string;
  readonly #verifier: ProvenanceVerifier;
  readonly #imageCoreDir: string | undefined;
  readonly #bakedDir: (id: string) => string | undefined;
  readonly #timeout: number;
  readonly #maxTarball: number;
  /** Installs, rollbacks and cleanups run one at a time: they all rewrite `active.json`. */
  #tail: Promise<unknown> = Promise.resolve();

  constructor(options: ModuleLayerOptions) {
    this.#layer = resolve(options.layerDir);
    this.#tuf = resolve(options.tufCachePath);
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#registry = (options.registry ?? REGISTRY).replace(/\/+$/, "");
    this.#verifier = options.verifier ?? sigstoreVerifier(this.#tuf);
    this.#imageCoreDir = options.imageCoreDir;
    this.#bakedDir = options.bakedAdapterDir ?? defaultBakedAdapterDir;
    this.#timeout = options.timeoutMs ?? TIMEOUT_MS;
    this.#maxTarball = options.maxTarballBytes ?? MAX_TARBALL_BYTES;
  }

  /** Installs `id@version` into the layer and makes it the active one. */
  install(request: InstallRequest): Promise<InstallResult> {
    return this.#exclusive(() => this.#install(request));
  }

  /**
   * Returns `id` to the image's own copy by dropping its `active.json` entry.
   *
   * The version directory stays: the running server swaps back within seconds,
   * but until then (or for as long as a swap is refused) it still runs from
   * there, and an adapter may import files from it lazily. `cleanup()` removes
   * it at the next start.
   */
  rollback(id: string): Promise<{ readonly removed: string | null }> {
    return this.#exclusive(async () => {
      if (!ID.test(id)) throw new LayerRefusal("not_official", `"${id}" is not a connector id.`);
      const active = await this.#readActive();
      const removed = active[id] ?? null;
      if (removed !== null) {
        const { [id]: _gone, ...rest } = active;
        await this.#writeActive(rest);
      }
      return { removed };
    });
  }

  /**
   * Removes a connector that only the layer has, by dropping its `active.json`
   * entry: the running server takes it out within seconds, and nothing is left
   * to fall back to, which is what tells it apart from `rollback`.
   *
   * Refuses an id the image bakes in (`has_image_copy`: that is a rollback) and
   * one the layer does not hold (`not_installed`). As with `rollback`, the
   * version directory stays, because the running server may still import files
   * from it until it has let go; `cleanup()` deletes it at the next start.
   */
  uninstall(id: string): Promise<{ readonly removed: string }> {
    return this.#exclusive(async () => {
      if (typeof id !== "string" || !ID.test(id)) throw new LayerRefusal("not_official", `"${id}" is not a connector id.`);
      if (this.#bakedDir(id) !== undefined) {
        throw new LayerRefusal("has_image_copy", "The image carries this connector, so there is nothing to uninstall: go back to the image's version instead.");
      }
      const active = await this.#readActive();
      const removed = active[id];
      if (removed === undefined) throw new LayerRefusal("not_installed", "This connector is not installed in the module layer.");
      const { [id]: _gone, ...rest } = active;
      await this.#writeActive(rest);
      return { removed };
    });
  }

  /**
   * Deletes what the layer no longer needs: version directories `active.json`
   * does not reference, leftover temp directories, and entries whose version is
   * not newer than the image's (the image won; the layer entry is dead weight).
   *
   * Call it only when no server can be running from the layer, that is at
   * start, before or as the server reads `active.json`: a directory that is
   * no longer referenced may still be the one a running server loaded.
   */
  cleanup(): Promise<CleanupResult> {
    return this.#exclusive(async () => {
      const dropped: string[] = [];
      const active = await this.#readActive();
      const kept: Record<string, string> = {};
      for (const [id, version] of Object.entries(active)) {
        const baked = this.#bakedVersion(id);
        // A baked version that cannot be compared keeps the entry, as install treats the layer as newer.
        if (baked !== null && (compareVersions(version, baked) ?? 1) <= 0) dropped.push(`${id}@${version}`);
        else kept[id] = version;
      }
      if (dropped.length > 0) await this.#writeActive(kept);

      const removed: string[] = [];
      const wanted = new Set(Object.entries(kept).map(([id, version]) => `${ADAPTER_PREFIX}${id}@${version}`));
      for (const entry of await this.#entries()) {
        if (wanted.has(entry.name)) continue;
        await rm(join(this.#layer, entry.name), { recursive: true, force: true });
        removed.push(entry.name);
      }
      return { removed, dropped };
    });
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  // -- install --------------------------------------------------------------

  async #install(request: InstallRequest): Promise<InstallResult> {
    const { id, version } = request;
    if (typeof id !== "string" || !ID.test(id) || !OFFICIAL_PACKAGE.test(`${SCOPE}${id}`)) {
      throw new LayerRefusal("not_official", "Only official connectors can be installed.");
    }
    if (typeof version !== "string" || !RELEASE.test(version)) {
      throw new LayerRefusal("bad_version", "Only a plain release version can be installed.");
    }
    const baked = this.#bakedVersion(id);
    if (baked !== null && (compareVersions(version, baked) ?? 1) <= 0) {
      throw new LayerRefusal("not_newer", `The image already carries ${baked}, which is not older than ${version}.`);
    }

    const name = `${SCOPE}${id}`;
    const encoded = name.replace("/", "%2f");
    const integrity = await this.#manifest(encoded, name, version);
    await this.#provenance(encoded, name, version, integrity.hex);

    const finalName = `${ADAPTER_PREFIX}${id}@${version}`;
    const finalDir = join(this.#layer, finalName);
    await mkdir(this.#layer, { recursive: true });

    if (await this.#complete(finalDir, name, version)) {
      // Complete is not the same as still fitting this image: an image upgrade can move
      // core or a library, so the reused directory gets every check and fresh links.
      await this.#check(finalDir, id, name, version);
      try {
        await this.#link(finalDir, id, await this.#manifestOf(finalDir));
      } catch (error) {
        throw error instanceof LayerRefusal ? error : new LayerRefusal("io", "The package's links could not be refreshed in the module layer.");
      }
    } else {
      const tarball = await this.#download(integrity.tarball, integrity.hex);
      const files = readPackageTarball(tarball);
      const temp = join(this.#layer, `.tmp-${randomBytes(8).toString("hex")}`);
      try {
        await this.#unpack(temp, files);
        await this.#check(temp, id, name, version);
        await this.#link(temp, id, await this.#manifestOf(temp));
        await rm(finalDir, { recursive: true, force: true });
        await rename(temp, finalDir);
      } catch (error) {
        await rm(temp, { recursive: true, force: true });
        throw error instanceof LayerRefusal ? error : new LayerRefusal("io", "The package could not be written to the module layer.");
      }
    }

    const active = await this.#readActive();
    const previous = active[id] ?? null;
    await this.#writeActive({ ...active, [id]: version });
    return { id, version, previous, path: finalDir };
  }

  async #get(url: string, accept: string): Promise<Response> {
    try {
      return await this.#fetch(url, {
        headers: { accept },
        signal: AbortSignal.timeout(this.#timeout),
        // The registry serves tarballs directly; a redirect would leave the origin this checks.
        redirect: "error",
      });
    } catch {
      throw new LayerRefusal("network", "Could not reach the npm registry.");
    }
  }

  async #json(url: string, missing?: LayerRefusal): Promise<unknown> {
    const response = await this.#get(url, "application/json");
    if (response.status === 404 && missing !== undefined) throw missing;
    if (!response.ok) throw new LayerRefusal("network", `The npm registry answered ${response.status}.`);
    try {
      const body = Buffer.from(await response.arrayBuffer());
      if (body.length > MAX_JSON_BYTES) throw new Error("too large");
      return JSON.parse(body.toString("utf8")) as unknown;
    } catch {
      throw new LayerRefusal("network", "The npm registry sent an answer that could not be read.");
    }
  }

  #sameOrigin(url: string): boolean {
    try {
      return new URL(url).origin === new URL(this.#registry).origin;
    } catch {
      return false;
    }
  }

  async #manifest(encoded: string, name: string, version: string): Promise<{ hex: string; tarball: string }> {
    const body = await this.#json(
      `${this.#registry}/${encoded}/${version}`,
      new LayerRefusal("network", `The registry has no ${name}@${version}.`),
    );
    if (!isRecord(body) || body["name"] !== name || body["version"] !== version || !isRecord(body["dist"])) {
      throw new LayerRefusal("provenance_invalid", "The registry's manifest is not for the requested version.");
    }
    const dist = body["dist"];
    const integrity = SHA512_INTEGRITY.exec(typeof dist["integrity"] === "string" ? dist["integrity"] : "");
    if (integrity === null) {
      throw new LayerRefusal("integrity_mismatch", "The registry does not publish a sha512 integrity for this version.");
    }
    const tarball = dist["tarball"];
    if (typeof tarball !== "string" || !this.#sameOrigin(tarball)) {
      throw new LayerRefusal("provenance_invalid", "The tarball is not served from the npm registry's own origin.");
    }
    const attestations = isRecord(dist["attestations"]) ? dist["attestations"]["url"] : undefined;
    if (typeof attestations !== "string") {
      throw new LayerRefusal("no_provenance", "This version was published without provenance.");
    }
    // The advertised attestations URL is only a sign they exist: the request goes to the
    // configured registry at the one path built from the validated name and version.
    if (!this.#sameOrigin(attestations)) {
      throw new LayerRefusal("provenance_invalid", "The attestations are not served from the npm registry's own origin.");
    }
    return { hex: Buffer.from(integrity[1] as string, "base64").toString("hex"), tarball };
  }

  async #provenance(encoded: string, name: string, version: string, digestHex: string): Promise<void> {
    const none = new LayerRefusal("no_provenance", "This version was published without provenance.");
    const body = await this.#json(`${this.#registry}/-/npm/v1/attestations/${encoded}@${version}`, none);
    const attestations = isRecord(body) && Array.isArray(body["attestations"]) ? (body["attestations"] as unknown[]) : [];
    const entry = attestations.find((candidate) => isRecord(candidate) && candidate["predicateType"] === SLSA_PROVENANCE);
    if (!isRecord(entry) || !isRecord(entry["bundle"])) throw none;
    const bundle = entry["bundle"];

    await this.#verifier.verify(bundle);

    // The signature covers the envelope's payload, so these are the signed claims.
    const envelope = bundle["dsseEnvelope"];
    if (!isRecord(envelope) || envelope["payloadType"] !== IN_TOTO_PAYLOAD || typeof envelope["payload"] !== "string") {
      throw new LayerRefusal("provenance_invalid", "The provenance is not an in-toto statement.");
    }
    let statement: Statement;
    try {
      statement = JSON.parse(Buffer.from(envelope["payload"], "base64").toString("utf8")) as Statement;
    } catch {
      throw new LayerRefusal("provenance_invalid", "The provenance statement could not be read.");
    }
    if (statement.predicateType !== SLSA_PROVENANCE) {
      throw new LayerRefusal("provenance_invalid", "The statement is not SLSA provenance.");
    }

    const subjects = Array.isArray(statement.subject) ? statement.subject : [];
    const subject = subjects[0];
    // `@` of the scope is the only character the purl encodes.
    const purl = `pkg:npm/${name.replace("@", "%40")}@${version}`;
    if (subjects.length !== 1 || subject === undefined || subject.name !== purl) {
      throw new LayerRefusal("provenance_invalid", "The provenance is about a different package or version.");
    }
    const attested = subject.digest?.["sha512"];
    if (typeof attested !== "string" || attested.toLowerCase() !== digestHex) {
      throw new LayerRefusal("integrity_mismatch", "The attested digest is not the one the registry publishes.");
    }

    const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow;
    if (
      workflow?.repository !== WORKFLOW.repository ||
      workflow.path !== WORKFLOW.path ||
      workflow.ref !== WORKFLOW.ref
    ) {
      throw new LayerRefusal("identity_mismatch", "The release was not built by this project's release workflow on main.");
    }
  }

  async #download(url: string, digestHex: string): Promise<Buffer> {
    const response = await this.#get(url, "application/octet-stream");
    if (!response.ok) throw new LayerRefusal("network", `The npm registry answered ${response.status} for the tarball.`);
    const tooLarge = new LayerRefusal("too_large", "The package is larger than the installer accepts.");
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > this.#maxTarball) throw tooLarge;

    const chunks: Buffer[] = [];
    let total = 0;
    try {
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error("no body");
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > this.#maxTarball) {
          await reader.cancel();
          throw tooLarge;
        }
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      if (error === tooLarge) throw error;
      throw new LayerRefusal("network", "The tarball download failed.");
    }

    const tarball = Buffer.concat(chunks);
    if (createHash("sha512").update(tarball).digest("hex") !== digestHex) {
      throw new LayerRefusal("integrity_mismatch", "The downloaded package is not the one that was attested.");
    }
    return tarball;
  }

  async #unpack(temp: string, files: readonly TarFile[]): Promise<void> {
    await mkdir(temp, { recursive: true });
    const root = resolve(temp);
    for (const file of files) {
      const target = resolve(root, file.path);
      // `pathOf` already refused every escape; this holds if it ever misses one.
      if (!target.startsWith(root + sep)) throw unsafe(`"${file.path}" leaves the package`);
      try {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.data, { flag: "wx", mode: 0o644 });
      } catch {
        throw unsafe(`"${file.path}" collides with another entry`);
      }
    }
  }

  async #manifestOf(directory: string): Promise<Record<string, unknown>> {
    const parsed = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as unknown;
    if (!isRecord(parsed)) throw new LayerRefusal("invalid_package", "The package's manifest is not an object.");
    return parsed;
  }

  async #complete(directory: string, name: string, version: string): Promise<boolean> {
    try {
      const manifest = await this.#manifestOf(directory);
      if (manifest["name"] !== name || manifest["version"] !== version) return false;
      const main = typeof manifest["main"] === "string" ? manifest["main"] : "dist/index.js";
      return existsSync(resolve(directory, main)) && existsSync(join(directory, "node_modules", "@pontix", "core"));
    } catch {
      return false;
    }
  }

  async #check(directory: string, id: string, name: string, version: string): Promise<void> {
    let manifest: Record<string, unknown>;
    try {
      manifest = await this.#manifestOf(directory);
    } catch (error) {
      throw error instanceof LayerRefusal ? error : new LayerRefusal("invalid_package", "The package has no readable package.json.");
    }
    if (manifest["name"] !== name || manifest["version"] !== version) {
      throw new LayerRefusal("invalid_package", "The package's manifest names a different package or version.");
    }
    const main = typeof manifest["main"] === "string" ? manifest["main"] : "dist/index.js";
    const entry = resolve(directory, main);
    if (!entry.startsWith(resolve(directory) + sep) || !existsSync(entry)) {
      throw new LayerRefusal("invalid_package", "The package's entrypoint is missing.");
    }

    const peers = isRecord(manifest["peerDependencies"]) ? manifest["peerDependencies"] : {};
    const range = peers["@pontix/core"];
    if (typeof range !== "string") {
      throw new LayerRefusal("invalid_package", "The package does not declare its @pontix/core peer.");
    }
    const core = this.#coreDir();
    const coreVersion = readManifestSync(core)?.version;
    if (typeof coreVersion !== "string" || !satisfiesRange(coreVersion, range)) {
      throw new LayerRefusal(
        "core_incompatible",
        `This version needs @pontix/core ${range}, and the image carries ${typeof coreVersion === "string" ? coreVersion : "an unreadable version"}: it needs a new image.`,
      );
    }
    for (const other of Object.keys(peers)) {
      if (other !== "@pontix/core") {
        throw new LayerRefusal("dependency_changed", `This version asks for the peer ${other}: it needs a new image.`);
      }
    }

    // The rule for a library of an adapter is "unchanged from the image's copy":
    // the image vouches for the exact version, and the layer links that copy. A
    // connector the image does not bake in has no copy to vouch for anything, so
    // it may bring no library at all: only `@pontix/core`, which the image
    // always has. A connector with a library arrives with a new image.
    const layerOnly = this.#bakedDir(id) === undefined;
    const allowed = layerOnly ? [] : (ADAPTER_DEPENDENCY_EXCEPTIONS[id] ?? []);
    for (const field of ["dependencies", "optionalDependencies"] as const) {
      const declared = isRecord(manifest[field]) ? manifest[field] : {};
      for (const [dependency, wanted] of Object.entries(declared)) {
        if (!allowed.includes(dependency)) {
          throw new LayerRefusal(
            layerOnly ? "layer_only_dependency" : "dependency_changed",
            layerOnly
              ? `This connector depends on ${dependency}, and the image has no copy of the connector to take it from: it needs a new image.`
              : `This version depends on ${dependency}, which the image does not carry: it needs a new image.`,
          );
        }
        const baked = this.#imageDependency(id, dependency);
        if (field !== "dependencies" || typeof wanted !== "string" || !EXACT_VERSION.test(wanted) || baked?.version !== wanted) {
          throw new LayerRefusal(
            "dependency_changed",
            `This version needs ${dependency}@${String(wanted)} and the image carries ${baked?.version ?? "no copy"}: it needs a new image.`,
          );
        }
      }
    }
    const bundled = manifest["bundleDependencies"] ?? manifest["bundledDependencies"];
    if (bundled !== undefined && bundled !== false && !(Array.isArray(bundled) && bundled.length === 0)) {
      throw new LayerRefusal("dependency_changed", "This version bundles its own dependencies: it needs a new image.");
    }
  }

  async #link(directory: string, id: string, manifest: Record<string, unknown>): Promise<void> {
    const links: [string, string][] = [["@pontix/core", this.#coreDir()]];
    const declared = isRecord(manifest["dependencies"]) ? Object.keys(manifest["dependencies"]) : [];
    for (const dependency of declared) {
      const baked = this.#imageDependency(id, dependency);
      if (baked === undefined) throw new LayerRefusal("dependency_changed", `The image has no copy of ${dependency}: it needs a new image.`);
      links.push([dependency, baked.dir]);
    }
    for (const [dependency, target] of links) {
      const at = join(directory, "node_modules", ...dependency.split("/"));
      await mkdir(dirname(at), { recursive: true });
      // A reused directory has links from an earlier image; removing a symlink never touches its target.
      await rm(at, { recursive: true, force: true });
      await symlink(target, at, "dir");
    }
  }

  // -- the image ------------------------------------------------------------

  #coreDir(): string {
    const found = this.#imageCoreDir ?? findPackageDir(dirname(fileURLToPath(import.meta.url)), "@pontix/core");
    if (found === undefined) throw new LayerRefusal("core_incompatible", "The image's @pontix/core could not be found.");
    return found;
  }

  #bakedVersion(id: string): string | null {
    const directory = this.#bakedDir(id);
    if (directory === undefined) return null;
    const version = readManifestSync(directory)?.version;
    return typeof version === "string" ? version : null;
  }

  #imageDependency(id: string, name: string): { dir: string; version: string } | undefined {
    const baked = this.#bakedDir(id);
    if (baked === undefined) return undefined;
    const dir = findPackageDir(baked, name);
    const version = dir === undefined ? undefined : readManifestSync(dir)?.version;
    return dir !== undefined && typeof version === "string" ? { dir, version } : undefined;
  }

  // -- active.json ----------------------------------------------------------

  async #readActive(): Promise<Record<string, string>> {
    try {
      const parsed = JSON.parse(await readFile(join(this.#layer, "active.json"), "utf8")) as unknown;
      if (!isRecord(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] => ID.test(entry[0]) && typeof entry[1] === "string" && RELEASE.test(entry[1]),
        ),
      );
    } catch {
      return {};
    }
  }

  async #writeActive(active: Readonly<Record<string, string>>): Promise<void> {
    await mkdir(this.#layer, { recursive: true });
    const temp = join(this.#layer, `.tmp-active-${randomBytes(8).toString("hex")}.json`);
    try {
      await writeFile(temp, `${JSON.stringify(active, null, 2)}\n`);
      await rename(temp, join(this.#layer, "active.json"));
    } catch {
      await rm(temp, { force: true });
      throw new LayerRefusal("io", "The module layer's active.json could not be written.");
    }
  }

  /** The layer's own entries: version directories (with their id) and leftover temp files. */
  async #entries(): Promise<{ name: string; id?: string }[]> {
    let names: string[];
    try {
      names = await readdir(this.#layer);
    } catch {
      return [];
    }
    const found: { name: string; id?: string }[] = [];
    for (const name of names) {
      if (name.startsWith(".tmp-")) {
        found.push({ name });
        continue;
      }
      const match = /^adapter-([a-z][a-z0-9-]{0,39})@(\d+\.\d+\.\d+)$/.exec(name);
      if (match !== null) found.push({ name, id: match[1] as string });
    }
    return found;
  }
}

/**
 * Where the image keeps an adapter, in the order the CLI resolves them: an
 * install under the panel's or the CLI's `node_modules`, then the workspace
 * checkout `adapters/<id>` (the image only links `mercadona` into the CLI; the
 * rest are found there).
 */
export function defaultBakedAdapterDir(id: string, from = dirname(fileURLToPath(import.meta.url))): string | undefined {
  const name = `${SCOPE}${id}`;
  const direct = findPackageDir(from, name);
  if (direct !== undefined) return direct;
  const cli = findPackageDir(from, "@pontix/cli");
  const viaCli = cli === undefined ? undefined : findPackageDir(cli, name);
  if (viaCli !== undefined) return viaCli;
  let dir: string;
  try {
    dir = realpathSync(from);
  } catch {
    return undefined;
  }
  for (;;) {
    const candidate = join(dir, "adapters", id);
    // Only the adapter itself: an unrelated `adapters/<id>` higher up must not
    // become the baseline every comparison, cleanup and rollback trusts.
    const manifest = readManifestSync(candidate);
    if (manifest?.name === name && manifest.version !== undefined) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
