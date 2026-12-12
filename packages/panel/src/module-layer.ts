/**
 * The installer for the module layer: puts a verified official connector into
 * the data volume so a container can run it without a new image. The image
 * carries no connector: every one is installed, and updated, through here.
 *
 * What the CLI reads (see `packages/cli/src/registry.ts`):
 *
 * - `<layer>/active.json`, `{ "<id>": "<version>" }`;
 * - `<layer>/adapter-<id>@<version>/`, a real directory holding the package;
 * - `<layer>/previous.json`, `{ "<id>": { "version", "keptAt" } }`: the one earlier
 *   version an update replaced and when it was kept (ISO time), whose directory
 *   is kept so the panel can go back to it. The panel offers that for a week
 *   after `keptAt`; an older build's plain `"<version>"` entry still reads, as
 *   kept when the file was last written.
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
 *    image's core. The image has no copy of any connector to vouch for a
 *    library, so its libraries come from `pontix-deps.json`, a manifest of the
 *    exact dependency closure (name, version, sha512 integrity) that the
 *    release workflow embeds in the tarball. It is read only after 1-4 held,
 *    so our signature vouches for it; each entry is then fetched from the
 *    registry's own origin, its bytes compared with the pinned integrity,
 *    refused if it has a lifecycle script or native code to build, and laid
 *    out pnpm-style under `node_modules/.pontix-deps`. A connector with
 *    libraries but no manifest (published before it existed) is refused.
 * 6. No script of any package is ever run, and no second copy of core exists:
 *    the version directory links the image's own.
 *
 * Every refusal is a `LayerRefusal` with a code and a message for the operator,
 * and leaves nothing behind: work happens in `.tmp-*` and is renamed into place
 * only once everything above held.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { ID } from "./config.js";
import { OFFICIAL_PACKAGE, REGISTRY, compareVersions } from "./updates.js";

/** Why an install was refused. Stable: the page keys its message on it. */
export type RefusalCode =
  | "not_official"
  | "bad_version"
  | "no_provenance"
  | "provenance_invalid"
  | "verifier_unavailable"
  | "identity_mismatch"
  | "integrity_mismatch"
  | "unsafe_archive"
  | "invalid_package"
  | "core_incompatible"
  | "dependency_changed"
  | "deps_manifest_missing"
  | "deps_manifest_invalid"
  | "deps_not_covered"
  | "dependency_script"
  | "dependency_native"
  | "too_large"
  | "not_installed"
  | "no_previous"
  | "busy"
  | "network"
  | "install_timeout"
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
/** How many third-party packages one connector's pinned closure may hold. */
const MAX_DEPENDENCIES = 200;

/** Where the release workflow embeds the pinned dependency closure; see `scripts/pack-deps.mjs`. */
export const DEPENDENCY_MANIFEST = "pontix-deps.json";
const DEPENDENCY_DIRECTORY = ".pontix-deps";
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const LIFECYCLE_SCRIPTS = ["preinstall", "install", "postinstall"] as const;
const TIMEOUT_MS = 30_000;
/** One install, tarball to last library, gets this long: installs are serialized, so a slow registry would hold every layer operation. */
const INSTALL_DEADLINE_MS = 180_000;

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

/**
 * The path below the archive's single top-level folder, or null for that folder itself.
 *
 * npm packs into `package/`, but npm itself strips whatever the first folder is,
 * and some published tarballs use another name (DefinitelyTyped's `@types/*`
 * ship under `events/`, for instance). So any one name is accepted as the root,
 * as long as every entry shares it: an archive with two roots is refused.
 */
function pathOf(raw: string, root: { name?: string }): string | null {
  if (raw === "" || raw.includes("\0") || raw.includes("\\") || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw unsafe(`"${raw}" is not a relative path`);
  }
  const segments = raw.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw unsafe(`"${raw}" climbs out of the package`);
  const first = segments[0];
  if (first === undefined) throw unsafe(`"${raw}" is not a relative path`);
  if (root.name === undefined) root.name = first;
  else if (first !== root.name) throw unsafe(`"${raw}" is outside the ${root.name}/ folder the rest of the archive is in`);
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
 * other type, an absolute or `..` path, and anything outside the archive's one
 * top-level folder (`package/` for anything npm packed) is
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
  const root: { name?: string } = {};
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
    const path = pathOf(raw, root);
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

/** The version of the `@pontix/core` this panel runs with (the image's), or undefined when it cannot be read. */
export function imageCoreVersion(from = dirname(fileURLToPath(import.meta.url))): string | undefined {
  const dir = findPackageDir(from, "@pontix/core");
  const version = dir === undefined ? undefined : readManifestSync(dir)?.version;
  return typeof version === "string" ? version : undefined;
}

function readManifestSync(directory: string): { name?: unknown; version?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
  } catch {
    return undefined;
  }
}

/** One `previous.json` entry: the earlier version the layer keeps and when it was kept, as an ISO time. */
interface KeptVersion {
  readonly version: string;
  readonly keptAt: string;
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
  readonly timeoutMs?: number;
  /** The whole of one install (connector, attestations, every library), in milliseconds. Defaults to 3 minutes. */
  readonly installDeadlineMs?: number;
  /** What `os`, `cpu` and `libc` restrictions of a library are matched against. Defaults to this process; tests inject one. */
  readonly platform?: Platform;
  readonly maxTarballBytes?: number;
  /** The clock, in epoch milliseconds, that stamps when a previous version was kept. Defaults to `Date.now`; tests inject one. */
  readonly now?: () => number;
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
  /** The version `active.json` held for this id before, if any: it is now the one kept to go back to. */
  readonly previous: string | null;
  readonly path: string;
}

export interface CleanupResult {
  /** Version directories and temp directories deleted. */
  readonly removed: readonly string[];
}

export interface RollbackResult {
  readonly id: string;
  /** The version that was active and is now the one kept, so going back again undoes this. */
  readonly from: string;
  /** The version that is active now. */
  readonly to: string;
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

/** The libraries a package.json asks for at run time: dependencies and optionalDependencies. */
function declaredDependencies(manifest: Record<string, unknown>): [string, unknown][] {
  return (["dependencies", "optionalDependencies"] as const).flatMap((field) => {
    const declared = manifest[field];
    return isRecord(declared) ? Object.entries(declared) : [];
  });
}

/** One pinned package of a connector's dependency closure, as the signed manifest names it. */
interface DependencyEntry {
  readonly name: string;
  readonly version: string;
  readonly digestHex: string;
  readonly tarball: string | undefined;
  /** Its own dependencies, required and optional: name to exact version, each another entry of the closure. */
  readonly edges: Readonly<Record<string, string>>;
  /** The names among `edges` that are optional: only those may be skipped on a platform mismatch. */
  readonly optionalEdges: ReadonlySet<string>;
}

interface DependencyPlan {
  /** What the connector's package.json declares: name to exact version. */
  readonly direct: Readonly<Record<string, string>>;
  /** The entries this platform installs, reachable from `direct`. */
  readonly entries: readonly DependencyEntry[];
}

const entryKey = (name: string, version: string): string => `${name}@${version}`;

/** The `node_modules` directory one pinned package lives in, with its own libraries linked beside it. */
const closureSlot = (directory: string, name: string, version: string): string =>
  join(directory, "node_modules", DEPENDENCY_DIRECTORY, `${name.replace("/", "+")}@${version}`, "node_modules");

/** What a library's `os`, `cpu` and `libc` lists are matched against; `libc` is only known on Linux. */
export interface Platform {
  readonly os: string;
  readonly cpu: string;
  readonly libc?: "glibc" | "musl" | undefined;
}

/**
 * This process's platform. On Linux the libc is told the way npm and pnpm do:
 * the Node diagnostic report names a glibc runtime version when the runtime is
 * glibc. When the report is unavailable or has no header, it cannot say, so the
 * musl dynamic loader decides instead (as detect-libc does): musl when
 * `/lib/ld-musl-*` exists, glibc otherwise. A failed report never turns a glibc
 * host into musl on its own.
 */
export function currentPlatform(): Platform {
  if (process.platform !== "linux") return { os: process.platform, cpu: process.arch };
  return { os: process.platform, cpu: process.arch, libc: linuxLibc() };
}

function linuxLibc(): "glibc" | "musl" {
  try {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: unknown } } | undefined)?.header;
    if (header !== undefined) return typeof header.glibcVersionRuntime === "string" ? "glibc" : "musl";
  } catch {
    // The report could not be produced: fall through to the loader check.
  }
  try {
    return readdirSync("/lib").some((name) => name.startsWith("ld-musl-")) ? "musl" : "glibc";
  } catch {
    return "glibc";
  }
}

/** Whether an npm `os` or `cpu` list, with its `!` negations, admits `current`. */
function platformAllows(list: unknown, current: string): boolean {
  if (!Array.isArray(list) || list.length === 0) return true;
  const items = list.filter((item): item is string => typeof item === "string");
  if (items.some((item) => item === `!${current}`)) return false;
  const positive = items.filter((item) => !item.startsWith("!"));
  return positive.length === 0 || positive.includes(current);
}

const badManifest = (why: string): LayerRefusal =>
  new LayerRefusal("deps_manifest_invalid", `The connector's dependency manifest (${DEPENDENCY_MANIFEST}) is not valid: ${why}.`);

/**
 * The plan a connector's `pontix-deps.json` describes, or a refusal. Pure: it
 * reads nothing but its arguments. `declared` is what the connector's own
 * package.json asks for; the manifest must pin exactly those, at exactly those
 * versions, and a closure that is complete (every edge lands on an entry) and
 * tight (every entry is reachable). Ranges are refused everywhere.
 */
function parseDependencyManifest(
  raw: string,
  name: string,
  version: string,
  declared: Readonly<Record<string, unknown>>,
  optional: ReadonlySet<string>,
  sameOrigin: (url: string) => boolean,
  platform: Platform,
): DependencyPlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw badManifest("it is not JSON");
  }
  if (!isRecord(parsed) || parsed["format"] !== 1) throw badManifest("it is not a format 1 document");
  if (parsed["package"] !== name || parsed["version"] !== version) throw badManifest("it was written for another package or version");

  const exact = (label: string, value: unknown): string => {
    if (typeof value !== "string" || !EXACT_VERSION.test(value)) {
      throw badManifest(`${label} is ${typeof value === "string" ? `the range or tag "${value}"` : "not a version"}, not an exact version`);
    }
    return value;
  };
  const pinnedName = (value: string): string => {
    if (!PACKAGE_NAME.test(value) || value.length > 214 || value === "@pontix/core") throw badManifest(`"${value}" is not an installable package name`);
    return value;
  };

  const rawDirect = parsed["direct"];
  const rawEntries = parsed["dependencies"];
  if (!isRecord(rawDirect) || !Array.isArray(rawEntries)) throw badManifest("it lacks its direct list or its dependencies");
  if (rawEntries.length > MAX_DEPENDENCIES) {
    throw new LayerRefusal("too_large", `The connector's dependency closure holds more than ${MAX_DEPENDENCIES} packages.`);
  }

  const direct: Record<string, string> = {};
  for (const [dependency, wanted] of Object.entries(rawDirect)) direct[pinnedName(dependency)] = exact(`the direct dependency ${dependency}`, wanted);

  const all = new Map<string, DependencyEntry & { readonly installable: boolean }>();
  for (const item of rawEntries) {
    if (!isRecord(item)) throw badManifest("an entry is not an object");
    const entryName = pinnedName(typeof item["name"] === "string" ? item["name"] : "");
    const entryVersion = exact(entryName, item["version"]);
    const match = SHA512_INTEGRITY.exec(typeof item["integrity"] === "string" ? item["integrity"] : "");
    if (match === null) throw badManifest(`${entryName}@${entryVersion} has no sha512 integrity`);
    let tarball: string | undefined;
    if (item["tarball"] !== undefined) {
      if (typeof item["tarball"] !== "string" || !sameOrigin(item["tarball"])) {
        throw badManifest(`${entryName}@${entryVersion} is not served from the npm registry's own origin`);
      }
      tarball = item["tarball"];
    }
    const edges: Record<string, string> = {};
    const optionalEdges = new Set<string>();
    for (const field of ["dependencies", "optionalDependencies"] as const) {
      const rawEdges = item[field] ?? {};
      if (!isRecord(rawEdges)) throw badManifest(`${entryName}@${entryVersion} has malformed ${field}`);
      for (const [edge, wanted] of Object.entries(rawEdges)) {
        if (Object.hasOwn(edges, edge)) throw badManifest(`${entryName}@${entryVersion} lists ${edge} as both required and optional`);
        edges[pinnedName(edge)] = exact(`${entryName}@${entryVersion} depends on ${edge}, which`, wanted);
        if (field === "optionalDependencies") optionalEdges.add(edge);
      }
    }

    const key = entryKey(entryName, entryVersion);
    if (all.has(key)) throw badManifest(`${key} is listed twice`);
    all.set(key, {
      name: entryName,
      version: entryVersion,
      digestHex: Buffer.from(match[1] as string, "base64").toString("hex"),
      tarball,
      edges,
      optionalEdges,
      installable: platformAllows(item["os"], platform.os) && platformAllows(item["cpu"], platform.cpu) &&
        // npm and pnpm look at libc on Linux only.
        (platform.libc === undefined || platformAllows(item["libc"], platform.libc)),
    });
  }

  // What the connector declares must be what the manifest pins, no more and no less.
  for (const [dependency, wanted] of Object.entries(declared)) {
    if (typeof wanted !== "string" || !EXACT_VERSION.test(wanted)) {
      throw badManifest(`the connector asks for ${dependency}@${String(wanted)}, a range or tag rather than an exact version`);
    }
    if (direct[dependency] !== wanted || !all.has(entryKey(dependency, wanted))) {
      throw new LayerRefusal(
        "deps_not_covered",
        `The connector depends on ${dependency}@${wanted}, and its pinned dependency manifest does not cover it.`,
      );
    }
  }
  for (const dependency of Object.keys(direct)) {
    if (!(dependency in declared)) throw badManifest(`it pins ${dependency}, which the connector does not declare`);
  }

  // The closure must be closed and tight; an edge to a package this platform skips is dropped.
  const directKeys = new Set(Object.entries(direct).map(([dependency, wanted]) => entryKey(dependency, wanted)));
  const reached = new Map<string, DependencyEntry>();
  // Each queued key says whether the edge that led to it is optional.
  const queue: [string, boolean][] = Object.entries(direct).map(([dependency, wanted]) => [entryKey(dependency, wanted), optional.has(dependency)]);
  while (queue.length > 0) {
    const [key, viaOptional] = queue.pop() as [string, boolean];
    const entry = all.get(key);
    if (entry === undefined) throw badManifest(`${key} is depended on but not pinned`);
    if (!entry.installable) {
      // As npm does: an optional dependency this platform cannot run is skipped, a required one, at any depth, is not.
      if (!viaOptional) throw badManifest(`${key} is required and does not support this platform`);
      continue;
    }
    if (reached.has(key)) continue;
    reached.set(key, entry);
    for (const [edge, wanted] of Object.entries(entry.edges)) queue.push([entryKey(edge, wanted), entry.optionalEdges.has(edge)]);
  }
  // Tight: every pinned entry hangs off the connector's dependencies, through skipped packages too.
  const linked = new Set<string>();
  for (const pending = [...directKeys]; pending.length > 0; ) {
    const key = pending.pop() as string;
    if (linked.has(key)) continue;
    linked.add(key);
    for (const [edge, wanted] of Object.entries(all.get(key)?.edges ?? {})) pending.push(entryKey(edge, wanted));
  }
  for (const key of all.keys()) {
    if (!linked.has(key)) throw badManifest(`${key} is pinned but nothing depends on it`);
  }
  const entries = [...reached.values()].map((entry) => ({
    ...entry,
    edges: Object.fromEntries(Object.entries(entry.edges).filter(([edge, wanted]) => reached.has(entryKey(edge, wanted)))),
  }));
  const installed = Object.fromEntries(Object.entries(direct).filter(([dependency, wanted]) => reached.has(entryKey(dependency, wanted))));
  return { direct: installed, entries };
}

export class ModuleLayer {
  readonly #layer: string;
  readonly #tuf: string;
  readonly #fetch: typeof fetch;
  readonly #registry: string;
  readonly #verifier: ProvenanceVerifier;
  readonly #imageCoreDir: string | undefined;
  readonly #timeout: number;
  readonly #deadlineMs: number;
  /** Aborts when the install that holds the lock runs out of time. Set only while one runs. */
  #deadline: AbortSignal | undefined;
  readonly #platform: Platform;
  readonly #maxTarball: number;
  readonly #now: () => number;
  /** Installs, rollbacks and cleanups run one at a time: they all rewrite `active.json`. */
  #tail: Promise<unknown> = Promise.resolve();
  /** True from the moment an install is accepted until it settles, queued or running. */
  #installs = 0;

  constructor(options: ModuleLayerOptions) {
    this.#layer = resolve(options.layerDir);
    this.#tuf = resolve(options.tufCachePath);
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#registry = (options.registry ?? REGISTRY).replace(/\/+$/, "");
    this.#verifier = options.verifier ?? sigstoreVerifier(this.#tuf);
    this.#imageCoreDir = options.imageCoreDir;
    this.#timeout = options.timeoutMs ?? TIMEOUT_MS;
    this.#deadlineMs = options.installDeadlineMs ?? INSTALL_DEADLINE_MS;
    this.#platform = options.platform ?? currentPlatform();
    this.#maxTarball = options.maxTarballBytes ?? MAX_TARBALL_BYTES;
    this.#now = options.now ?? Date.now;
  }

  /** Installs `id@version` into the layer and makes it the active one. */
  install(request: InstallRequest): Promise<InstallResult> {
    this.#installs += 1;
    return this.#exclusive(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.#deadlineMs);
      this.#deadline = controller.signal;
      try {
        return await this.#install(request);
      } finally {
        clearTimeout(timer);
        this.#deadline = undefined;
        this.#installs -= 1;
      }
    });
  }

  /** Settles with `work`, or refuses `install_timeout` the moment the install's deadline passes, even if `work` never settles. */
  #within<T>(work: Promise<T>): Promise<T> {
    const signal = this.#deadline;
    if (signal === undefined) return work;
    const expired = (): LayerRefusal => new LayerRefusal("install_timeout", "Installing this connector took too long, so it was stopped. Try again in a moment.");
    if (signal.aborted) {
      work.catch(() => undefined);
      return Promise.reject(expired());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(expired());
      signal.addEventListener("abort", onAbort, { once: true });
      work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
  }

  /**
   * Goes back to the one earlier version the layer keeps for `id`, and keeps the
   * version it leaves, so going back again undoes it. Nothing is downloaded: the
   * kept directory is checked again as an install would check a reused one (it
   * must still fit this image's core) and its links are refreshed.
   *
   * Refuses `no_previous` when none is kept and `busy` while an install is
   * queued or running, so a swap never races the download it would be
   * overwritten by. The directory left behind stays in place: the running
   * server swaps within seconds, and until then, or for as long as a swap is
   * refused, it still runs from there.
   */
  rollback(id: string): Promise<RollbackResult> {
    if (this.#installs > 0) {
      return Promise.reject(new LayerRefusal("busy", "Another install is running. Try again when it has finished."));
    }
    return this.#exclusive(async () => {
      if (typeof id !== "string" || !ID.test(id)) throw new LayerRefusal("not_official", `"${id}" is not a connector id.`);
      const active = await this.#readActive();
      const from = active[id];
      if (from === undefined) throw new LayerRefusal("not_installed", "This connector is not installed in the module layer.");
      const kept = await this.#readPrevious();
      const to = kept[id]?.version;
      if (to === undefined || to === from) throw new LayerRefusal("no_previous", "There is no earlier version of this connector to go back to.");

      const name = `${SCOPE}${id}`;
      const directory = join(this.#layer, `${ADAPTER_PREFIX}${id}@${to}`);
      if (!(await this.#complete(directory, name, to))) {
        throw new LayerRefusal("no_previous", "The earlier version's files are no longer in the module layer.");
      }
      const plan = await this.#check(directory, name, to);
      if (plan !== undefined && !this.#closureIntact(directory, plan)) {
        throw new LayerRefusal("no_previous", "The earlier version's libraries are no longer complete in the module layer.");
      }
      try {
        await this.#link(directory);
      } catch (error) {
        throw error instanceof LayerRefusal ? error : new LayerRefusal("io", "The package's links could not be refreshed in the module layer.");
      }
      // active.json first: it is what the running server follows. A stop between the two
      // writes leaves previous.json naming the active version, which reads as "none".
      await this.#writeActive({ ...active, [id]: to });
      await this.#writePrevious({ ...kept, [id]: this.#keptNow(from) });
      return { id, from, to };
    });
  }

  /**
   * Removes a connector from the layer by dropping its `active.json` entry: the
   * running server takes it out within seconds. The kept previous version goes
   * with it, since there is nothing left to go back from.
   *
   * Refuses an id the layer does not hold (`not_installed`). The active version
   * directory stays, because the running server may still import files from it
   * until it has let go; `cleanup()` deletes it at the next start.
   */
  uninstall(id: string): Promise<{ readonly removed: string }> {
    return this.#exclusive(async () => {
      if (typeof id !== "string" || !ID.test(id)) throw new LayerRefusal("not_official", `"${id}" is not a connector id.`);
      const active = await this.#readActive();
      const removed = active[id];
      if (removed === undefined) throw new LayerRefusal("not_installed", "This connector is not installed in the module layer.");
      const { [id]: _gone, ...rest } = active;
      await this.#writeActive(rest);
      const kept = await this.#readPrevious();
      const dropped = kept[id];
      if (dropped !== undefined) {
        const { [id]: _previous, ...others } = kept;
        await this.#writePrevious(others);
        // Its directory stays until the next start's cleanup: after a rollback
        // the running server may still be loading from it.
      }
      return { removed };
    });
  }

  /**
   * Deletes what the layer no longer needs: version directories neither
   * `active.json` nor `previous.json` references, and leftover temp directories.
   *
   * Call it only when no server can be running from the layer, that is at
   * start, before or as the server reads `active.json`: a directory that is
   * no longer referenced may still be the one a running server loaded.
   */
  cleanup(): Promise<CleanupResult> {
    return this.#exclusive(async () => {
      const active = await this.#readActive();
      const kept = await this.#readPrevious();
      const removed: string[] = [];
      const wanted = new Set(
        [...Object.entries(active), ...Object.entries(kept).map(([id, entry]) => [id, entry.version] as const)].map(([id, version]) => `${ADAPTER_PREFIX}${id}@${version}`),
      );
      for (const entry of await this.#entries()) {
        if (wanted.has(entry.name)) continue;
        await rm(join(this.#layer, entry.name), { recursive: true, force: true });
        removed.push(entry.name);
      }
      return { removed };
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
    const name = `${SCOPE}${id}`;
    const encoded = name.replace("/", "%2f");
    const integrity = await this.#manifest(encoded, name, version);
    await this.#provenance(encoded, name, version, integrity.hex);

    const finalName = `${ADAPTER_PREFIX}${id}@${version}`;
    const finalDir = join(this.#layer, finalName);
    await mkdir(this.#layer, { recursive: true });

    let reuse = await this.#complete(finalDir, name, version);
    if (reuse) {
      // Complete is not the same as still fitting this image: an image upgrade can move
      // core, so the reused directory gets every check and fresh links.
      // It is reused only if its whole pinned closure is there; otherwise it is built again.
      const plan = await this.#check(finalDir, name, version);
      reuse = plan === undefined || this.#closureIntact(finalDir, plan);
    }
    if (reuse) {
      try {
        await this.#link(finalDir);
      } catch (error) {
        throw error instanceof LayerRefusal ? error : new LayerRefusal("io", "The package's links could not be refreshed in the module layer.");
      }
    } else {
      const tarball = await this.#download(integrity.tarball, integrity.hex);
      const files = readPackageTarball(tarball);
      const temp = join(this.#layer, `.tmp-${randomBytes(8).toString("hex")}`);
      try {
        await this.#unpack(temp, files);
        const plan = await this.#check(temp, name, version);
        await this.#link(temp);
        if (plan !== undefined) {
          const used = files.reduce((sum, file) => sum + file.data.length, 0);
          await this.#installDependencies(temp, plan, used);
        }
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
    await this.#keepPrevious(id, version, previous);
    return { id, version, previous, path: finalDir };
  }

  async #get(url: string, accept: string): Promise<Response> {
    try {
      const limit = AbortSignal.timeout(this.#timeout);
      return await this.#within(
        this.#fetch(url, {
          headers: { accept },
          signal: this.#deadline === undefined ? limit : AbortSignal.any([limit, this.#deadline]),
          // The registry serves tarballs directly; a redirect would leave the origin this checks.
          redirect: "error",
        }),
      );
    } catch (error) {
      if (error instanceof LayerRefusal) throw error;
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

    await this.#within(this.#verifier.verify(bundle));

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

  async #download(url: string, digestHex: string, mismatch = "The downloaded package is not the one that was attested."): Promise<Buffer> {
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
        const { done, value } = await this.#within(reader.read());
        if (done) break;
        total += value.length;
        if (total > this.#maxTarball) {
          await reader.cancel();
          throw tooLarge;
        }
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      if (error instanceof LayerRefusal) throw error;
      throw new LayerRefusal("network", "The tarball download failed.");
    }

    const tarball = Buffer.concat(chunks);
    if (createHash("sha512").update(tarball).digest("hex") !== digestHex) {
      throw new LayerRefusal("integrity_mismatch", mismatch);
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

  /**
   * Whether a version directory holds its whole pinned closure: every entry's
   * package under `.pontix-deps` with the name and version it should have, every
   * link between entries, and every direct link at the top.
   */
  #closureIntact(directory: string, plan: DependencyPlan): boolean {
    const slot = (name: string, version: string): string => closureSlot(directory, name, version);
    const present = (at: string, name: string, version: string): boolean => {
      const manifest = readManifestSync(at);
      return manifest?.name === name && manifest.version === version;
    };
    for (const entry of plan.entries) {
      if (!present(join(slot(entry.name, entry.version), ...entry.name.split("/")), entry.name, entry.version)) return false;
      for (const [edge, wanted] of Object.entries(entry.edges)) {
        if (!present(join(slot(entry.name, entry.version), ...edge.split("/")), edge, wanted)) return false;
      }
    }
    return Object.entries(plan.direct).every(([name, wanted]) => present(join(directory, "node_modules", ...name.split("/")), name, wanted));
  }

  async #check(directory: string, name: string, version: string): Promise<DependencyPlan | undefined> {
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

    const bundled = manifest["bundleDependencies"] ?? manifest["bundledDependencies"];
    if (bundled !== undefined && bundled !== false && !(Array.isArray(bundled) && bundled.length === 0)) {
      throw new LayerRefusal("dependency_changed", "This version bundles its own dependencies: it needs a new image.");
    }

    // The image carries no connector, so no copy can vouch for a library: they come from the
    // pinned closure our signed tarball carries.
    return this.#layerOnlyDependencies(directory, name, version, manifest);
  }

  /**
   * The plan for a connector's libraries: its `pontix-deps.json`,
   * read from the package our signature and checksum already vouched for.
   * Undefined when the connector has no library, which needs no manifest.
   */
  async #layerOnlyDependencies(
    directory: string,
    name: string,
    version: string,
    manifest: Record<string, unknown>,
  ): Promise<DependencyPlan | undefined> {
    const declared = Object.fromEntries(declaredDependencies(manifest));
    if ("@pontix/core" in declared) throw badManifest("@pontix/core must be a peer dependency, not a dependency");
    let raw: string | undefined;
    try {
      const file = join(directory, DEPENDENCY_MANIFEST);
      if (existsSync(file)) {
        raw = await readFile(file, "utf8");
        if (Buffer.byteLength(raw) > MAX_JSON_BYTES) throw badManifest("it is larger than the installer accepts");
      }
    } catch (error) {
      throw error instanceof LayerRefusal ? error : badManifest("it could not be read");
    }
    if (raw === undefined) {
      if (Object.keys(declared).length === 0) return undefined;
      throw new LayerRefusal(
        "deps_manifest_missing",
        `This connector depends on ${Object.keys(declared).join(", ")}, but its release carries no pinned dependency manifest (${DEPENDENCY_MANIFEST}), so the module layer cannot vouch for them: it needs a newer release of the connector.`,
      );
    }
    const optional = new Set(isRecord(manifest["optionalDependencies"]) ? Object.keys(manifest["optionalDependencies"]) : []);
    const plan = parseDependencyManifest(raw, name, version, declared, optional, (url) => this.#sameOrigin(url), this.#platform);
    return plan.entries.length === 0 ? undefined : plan;
  }

  /**
   * Fetches, verifies and lays out a connector's pinned closure under
   * `node_modules/.pontix-deps`, one directory per `name@version` the way pnpm
   * does, so two versions of a library coexist and Node's resolution (which
   * follows the real path of a symlink) finds each package's own libraries
   * beside it. Only the connector's direct dependencies are linked at the top.
   * Nothing is executed. `used` is what the connector's own files already take
   * of the unpacked budget.
   */
  async #installDependencies(directory: string, plan: DependencyPlan, used: number): Promise<void> {
    const slot = (name: string, version: string): string => closureSlot(directory, name, version);
    const where = (name: string, version: string): string => join(slot(name, version), ...name.split("/"));
    let unpacked = used;

    for (const entry of plan.entries) {
      const base = entry.name.slice(entry.name.lastIndexOf("/") + 1);
      const url = entry.tarball ?? `${this.#registry}/${entry.name}/-/${base}-${entry.version}.tgz`;
      const archive = await this.#download(
        url,
        entry.digestHex,
        `${entryKey(entry.name, entry.version)} is not the package the signed dependency manifest pins.`,
      );
      const files = readPackageTarball(archive);
      unpacked += files.reduce((sum, file) => sum + file.data.length, 0);
      if (unpacked > MAX_UNPACKED_BYTES) throw new LayerRefusal("too_large", "The connector and its dependencies unpack to more than the installer accepts.");
      this.#inspectDependency(entry, files);
      await this.#unpack(where(entry.name, entry.version), files);
    }

    const link = async (at: string, target: string): Promise<void> => {
      await mkdir(dirname(at), { recursive: true });
      await symlink(relative(dirname(at), target), at, "dir");
    };
    for (const entry of plan.entries) {
      for (const [edge, wanted] of Object.entries(entry.edges)) {
        await link(join(slot(entry.name, entry.version), ...edge.split("/")), where(edge, wanted));
      }
    }
    for (const [name, wanted] of Object.entries(plan.direct)) {
      await link(join(directory, "node_modules", ...name.split("/")), where(name, wanted));
    }
  }

  /** What a pinned library must be on the inside: itself, with nothing that runs or builds. */
  #inspectDependency(entry: DependencyEntry, files: readonly TarFile[]): void {
    const label = entryKey(entry.name, entry.version);
    const file = files.find((candidate) => candidate.path === "package.json");
    let manifest: unknown;
    try {
      manifest = JSON.parse(file?.data.toString("utf8") ?? "");
    } catch {
      throw new LayerRefusal("invalid_package", `${label} has no readable package.json.`);
    }
    if (!isRecord(manifest) || manifest["name"] !== entry.name || manifest["version"] !== entry.version) {
      throw new LayerRefusal("invalid_package", `${label} is not the package its manifest entry names.`);
    }
    // A compiled addon is native code too, whether it is built here or shipped prebuilt.
    if (files.some((candidate) => candidate.path === "binding.gyp" || candidate.path.endsWith(".node")) || manifest["gypfile"] === true) {
      throw new LayerRefusal(
        "dependency_native",
        `${label} has native code (a binding.gyp to compile, or a prebuilt .node binary), which the module layer never installs.`,
      );
    }
    const scripts = isRecord(manifest["scripts"]) ? manifest["scripts"] : {};
    const script = LIFECYCLE_SCRIPTS.find((hook) => hook in scripts);
    if (script !== undefined) {
      throw new LayerRefusal("dependency_script", `${label} runs a ${script} script when it is installed, which the module layer never does.`);
    }
  }

  async #link(directory: string): Promise<void> {
    const at = join(directory, "node_modules", "@pontix", "core");
    await mkdir(dirname(at), { recursive: true });
    // A reused directory has a link from an earlier image; removing a symlink never touches its target.
    await rm(at, { recursive: true, force: true });
    await symlink(this.#coreDir(), at, "dir");
  }

  // -- the image's core -----------------------------------------------------

  #coreDir(): string {
    const found = this.#imageCoreDir ?? findPackageDir(dirname(fileURLToPath(import.meta.url)), "@pontix/core");
    if (found === undefined) throw new LayerRefusal("core_incompatible", "The image's @pontix/core could not be found.");
    return found;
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

  /**
   * `previous.json`, `{ "<id>": { "version", "keptAt" } }`: the one earlier version kept per
   * connector. The files stay where the installer put them, in their own
   * `adapter-<id>@<version>` directory; this only says which one counts.
   */
  async #readPrevious(): Promise<Record<string, KeptVersion>> {
    try {
      const file = join(this.#layer, "previous.json");
      const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
      if (!isRecord(parsed)) return {};
      // A plain string is an older build's entry: kept when the file was last written.
      const written = (await stat(file)).mtime.toISOString();
      const kept: Record<string, KeptVersion> = {};
      for (const [id, entry] of Object.entries(parsed)) {
        if (!ID.test(id)) continue;
        if (typeof entry === "string" && RELEASE.test(entry)) {
          kept[id] = { version: entry, keptAt: written };
        } else if (isRecord(entry) && typeof entry.version === "string" && RELEASE.test(entry.version)) {
          const at = typeof entry.keptAt === "string" && !Number.isNaN(Date.parse(entry.keptAt)) ? entry.keptAt : written;
          kept[id] = { version: entry.version, keptAt: at };
        }
      }
      return kept;
    } catch {
      return {};
    }
  }

  /** `version`, kept as of now. */
  #keptNow(version: string): KeptVersion {
    return { version, keptAt: new Date(this.#now()).toISOString() };
  }

  async #writePrevious(previous: Readonly<Record<string, KeptVersion>>): Promise<void> {
    await mkdir(this.#layer, { recursive: true });
    const temp = join(this.#layer, `.tmp-previous-${randomBytes(8).toString("hex")}.json`);
    try {
      await writeFile(temp, `${JSON.stringify(previous, null, 2)}\n`);
      await rename(temp, join(this.#layer, "previous.json"));
    } catch {
      await rm(temp, { force: true });
      throw new LayerRefusal("io", "The module layer's previous.json could not be written.");
    }
  }

  /**
   * After an install made `version` active over `replaced`: the replaced version
   * becomes the one kept, and the one kept before it is deleted, so only one
   * earlier version is ever held. Installing the active version again changes
   * nothing. The dropped directory is left for the next start's cleanup, like
   * every unreferenced one: after a rollback the running server may still be
   * loading from it.
   */
  async #keepPrevious(id: string, version: string, replaced: string | null): Promise<void> {
    if (replaced === null || replaced === version) return;
    const kept = await this.#readPrevious();
    await this.#writePrevious({ ...kept, [id]: this.#keptNow(replaced) });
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
