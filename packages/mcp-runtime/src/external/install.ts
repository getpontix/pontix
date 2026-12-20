import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { nodeRangeAllows } from "./node-range.js";

/**
 * Installs the exact version of an npm package that an external stdio MCP
 * server runs from (issue #176, Decisions 2 and 3).
 *
 * The directory is Pontix's own, one per server and version, and is built in a
 * temporary sibling and renamed into place, so two installs of the same version
 * cannot corrupt each other and a half-written install is never run. `npm` runs
 * with `--ignore-scripts` always: third-party install hooks never execute. The
 * package's integrity is read from the lockfile npm generated and compared with
 * the one the owner pinned. The lockfile stays next to the install, and a
 * rebuild of the same version uses `npm ci` with it, so a later install gets the
 * same bytes for the dependencies too.
 */

/** Written last, after the integrity check, so its presence means "complete". */
const MARKER = ".pontix-install.json";
const LOCKFILE = "package-lock.json";

/** The npm flags every run shares. `--ignore-scripts` is not optional. */
const NPM_FLAGS = [
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--omit=dev",
  "--no-update-notifier",
  "--loglevel=error",
] as const;

const PACKAGE_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SERVER_ID = /^[a-z0-9-]+$/;
const MAX_NPM_OUTPUT_CHARS = 500;

/** Only this user reads what Pontix keeps for a server; the mode is a mask for others, not a sandbox. */
export const PRIVATE_DIR = 0o700;

export type McpInstallErrorKind =
  | "invalid_request"
  | "npm_failed"
  | "install_incomplete"
  | "fs_failed"
  | "integrity_mismatch"
  | "integrity_unreadable"
  | "bin_missing"
  | "bin_ambiguous"
  | "bin_unsafe";

/** Thrown by the installer; the message is safe to show the owner. Not retried by the supervisor. */
export class McpInstallError extends Error {
  constructor(
    readonly kind: McpInstallErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "McpInstallError";
  }
}

export interface CommandResult {
  readonly code: number | null;
  /** The tail of what the command printed on stderr, for an error message. */
  readonly stderr: string;
}

/** Runs one command with an args array, never through a shell. Injected so tests never touch the network. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly timeoutMs: number },
) => Promise<CommandResult>;

export const runCommand: CommandRunner = (command, args, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd, env: { ...env }, stdio: ["ignore", "ignore", "pipe"], shell: false });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      // Only the tail matters for a message; do not hold a chatty install in memory.
      stderr = (stderr + chunk.toString("utf8")).slice(-2_000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stderr: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });

/** What an install needs from one `mcpServers` entry. */
export interface InstallRequest {
  readonly serverId: string;
  readonly package: string;
  readonly version: string;
  /** The pinned `sha512-...`; when absent, the observed one is returned for the caller to pin. */
  readonly integrity?: string | undefined;
  readonly bin?: string | undefined;
}

export interface InstallOptions {
  /** The directory that holds every server's installs; see `mcpServersDir`. */
  readonly rootDir: string;
  readonly run?: CommandRunner;
  readonly npm?: string;
  readonly timeoutMs?: number;
  /** Where npm's own network settings come from. Defaults to `process.env`; only a few names are read. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Test seams: run between the steps of an install, to force an interleaving. */
  readonly hooks?: { readonly beforeRename?: () => Promise<void>; readonly afterPublish?: () => Promise<void> };
  /** The Node version `engines.node` is checked against. Defaults to the running one; a test seam. */
  readonly nodeVersion?: string;
}

export interface InstalledServer {
  /** The install directory: the child's working directory, and nothing outside it is ever run. */
  readonly dir: string;
  /** Absolute path of the executable inside `dir`. */
  readonly entry: string;
  /** What to spawn: `process.execPath` for a script, the file itself otherwise. */
  readonly command: string;
  readonly args: readonly string[];
  /** As npm recorded it; the caller pins this when the config had none. */
  readonly integrity: string;
  /** True when a completed install was found and npm did not run. */
  readonly reused: boolean;
  /**
   * Set when the package declares `engines.node` and the running Node is outside
   * it. A notice, never a refusal: a package may declare more than it needs.
   */
  readonly nodeMismatch?: NodeMismatch | undefined;
}

export interface NodeMismatch {
  /** The range the package declares, as written. */
  readonly required: string;
  /** The Node that is running. */
  readonly running: string;
}

/** The text of the notice, for the logs and for the owner's test result. */
export function nodeMismatchMessage(packageName: string, mismatch: NodeMismatch): string {
  return `${packageName} declares Node ${mismatch.required} but Pontix runs Node ${mismatch.running}. It may still work; if it does not, this is why.`;
}

interface Marker {
  readonly package: string;
  readonly version: string;
  readonly integrity: string;
}

/** `PONTIX_MCP_SERVERS_DIR`, else `<PONTIX_DATA_DIR>/mcp-servers`, matching the module layer's convention. */
export function mcpServersDir(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  const explicit = env["PONTIX_MCP_SERVERS_DIR"];
  if (explicit !== undefined && explicit !== "") return explicit;
  const data = env["PONTIX_DATA_DIR"];
  return data !== undefined && data !== "" ? join(data, "mcp-servers") : undefined;
}

/** `<root>/<serverId>`: everything Pontix keeps for one server. */
export function serverDir(rootDir: string, serverId: string): string {
  return join(rootDir, serverId);
}

/** Installs in this process that are running, by final directory: one at a time per server and version. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Serializes work on one key. Two installs of the same version in this process
 * then never race on the directory at all; the rename protocol in `publish`
 * only has to cope with another process.
 */
async function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = inFlight.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(work);
  const tail = run.catch(() => undefined);
  inFlight.set(key, tail);
  try {
    return await run;
  } finally {
    if (inFlight.get(key) === tail) inFlight.delete(key);
  }
}

export async function installStdioServer(request: InstallRequest, options: InstallOptions): Promise<InstalledServer> {
  validate(request);
  return await serialized(join(serverDir(options.rootDir, request.serverId), request.version), () => install(request, options));
}

async function install(request: InstallRequest, options: InstallOptions): Promise<InstalledServer> {
  const base = serverDir(options.rootDir, request.serverId);
  const finalDir = join(base, request.version);

  const existing = await completedInstall(finalDir, request);
  if (existing !== undefined) {
    // The pin may have been added or changed since this install was made.
    await rejectIfPinned(request, existing.integrity, finalDir);
    return { ...(await resolveEntry(finalDir, request, options.nodeVersion)), integrity: existing.integrity, reused: true };
  }

  await mkdir(base, { recursive: true, mode: PRIVATE_DIR });
  const staging = join(base, `.staging-${request.version}-${randomBytes(6).toString("hex")}`);
  let outcome: "published" | "existing";
  try {
    await mkdir(staging, { mode: PRIVATE_DIR });
    // A kept lockfile from an earlier install of this very version makes the
    // rebuild reproducible; without one this is the first install.
    const lock = await readFile(join(finalDir, LOCKFILE), "utf8").catch(() => undefined);
    await writeFile(
      join(staging, "package.json"),
      `${JSON.stringify({ name: `pontix-mcp-${request.serverId}`, private: true, dependencies: { [request.package]: request.version } })}\n`,
    );
    if (lock !== undefined) await writeFile(join(staging, LOCKFILE), lock);

    await runNpm(lock === undefined ? ["install", ...NPM_FLAGS] : ["ci", ...NPM_FLAGS], staging, base, options);

    const integrity = await observedIntegrity(staging, request.package);
    if (request.integrity !== undefined && request.integrity !== integrity) throw mismatch(request, integrity);
    // Resolved before the marker: an install that cannot be run is not complete.
    await resolveEntry(staging, request, options.nodeVersion);
    const marker: Marker = { package: request.package, version: request.version, integrity };
    await writeFile(join(staging, MARKER), `${JSON.stringify(marker)}\n`);

    outcome = await publish(staging, finalDir, base, request, options.hooks);
  } finally {
    // After a successful rename there is nothing left here; after a lost race or a failure this is the debris.
    await rm(staging, { recursive: true, force: true });
  }
  await options.hooks?.afterPublish?.();
  const done = await completedInstall(finalDir, request);
  if (done === undefined) {
    throw new McpInstallError("install_incomplete", "The install finished but is not complete: its marker or package could not be read back.");
  }
  if (outcome === "existing") await rejectIfPinned(request, done.integrity, finalDir);
  return { ...(await resolveEntry(finalDir, request, options.nodeVersion)), integrity: done.integrity, reused: outcome === "existing" };
}

function isExistsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOTEMPTY" || code === "EEXIST";
}

function fsFailed(what: string, error: unknown): McpInstallError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "unknown";
  return new McpInstallError("fs_failed", `Could not ${what} (${code}).`);
}

/**
 * Moves the finished staging directory into place without ever deleting an
 * install that is complete. A rename onto a populated directory fails, so a
 * complete install that another process put there first is simply used. An
 * incomplete one is renamed aside (atomic) and removed, then the rename is
 * tried once more.
 */
async function publish(
  staging: string,
  finalDir: string,
  base: string,
  request: InstallRequest,
  hooks: InstallOptions["hooks"],
): Promise<"published" | "existing"> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await hooks?.beforeRename?.();
    try {
      await rename(staging, finalDir);
      return "published";
    } catch (error) {
      if (!isExistsError(error)) throw fsFailed("move the finished install into place", error);
    }
    if ((await completedInstall(finalDir, request)) !== undefined) return "existing";
    const trash = join(base, `.trash-${randomBytes(6).toString("hex")}`);
    try {
      await rename(finalDir, trash);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw fsFailed("move an incomplete install aside", error);
      continue;
    }
    await rm(trash, { recursive: true, force: true });
  }
  throw new McpInstallError("install_incomplete", "An incomplete install of this version keeps reappearing; nothing was kept.");
}

function validate(request: InstallRequest): void {
  const bad = (what: string): never => {
    throw new McpInstallError("invalid_request", `${what} is not valid for an install.`);
  };
  if (!SERVER_ID.test(request.serverId)) bad("The server id");
  if (!PACKAGE_NAME.test(request.package)) bad("The package name");
  if (!EXACT_VERSION.test(request.version)) bad("The version (it must be exact)");
  if (request.integrity !== undefined && !/^sha512-[A-Za-z0-9+/]+=*$/.test(request.integrity)) bad("The integrity");
}

function mismatch(request: InstallRequest, observed: string): McpInstallError {
  return new McpInstallError(
    "integrity_mismatch",
    `${request.package}@${request.version} does not match the pinned integrity (pinned ${request.integrity ?? "none"}, got ${observed}). Nothing was kept.`,
  );
}

async function rejectIfPinned(request: InstallRequest, recorded: string, finalDir: string): Promise<void> {
  if (request.integrity === undefined || request.integrity === recorded) return;
  await rm(finalDir, { recursive: true, force: true });
  throw mismatch(request, recorded);
}

/** The marker of an install that is whole: marker valid, for this package and version, and the package on disk. */
async function completedInstall(dir: string, request: InstallRequest): Promise<Marker | undefined> {
  try {
    const marker = JSON.parse(await readFile(join(dir, MARKER), "utf8")) as Partial<Marker>;
    if (marker.package !== request.package || marker.version !== request.version || typeof marker.integrity !== "string") {
      return undefined;
    }
    await readFile(join(dir, "node_modules", ...request.package.split("/"), "package.json"));
    return { package: marker.package, version: marker.version, integrity: marker.integrity };
  } catch {
    return undefined;
  }
}

async function runNpm(args: readonly string[], cwd: string, base: string, options: InstallOptions): Promise<void> {
  const home = join(base, ".npm-home");
  await mkdir(home, { recursive: true, mode: PRIVATE_DIR });
  const result = await (options.run ?? runCommand)(options.npm ?? "npm", args, {
    cwd,
    env: npmEnv(home, options.env ?? process.env),
    timeoutMs: options.timeoutMs ?? 5 * 60_000,
  });
  if (result.code === 0) return;
  const tail = result.stderr.trim().replace(/\s+/g, " ").slice(-MAX_NPM_OUTPUT_CHARS);
  throw new McpInstallError("npm_failed", `npm ${args[0]} failed${result.code === null ? "" : ` (exit ${result.code})`}: ${tail || "no output"}`);
}

/** Names npm needs to reach a registry through the operator's network. Nothing else crosses: no Pontix or upstream secrets. */
const NPM_PASSTHROUGH = [
  "PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "npm_config_registry",
] as const;

function npmEnv(home: string, source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = { HOME: home, npm_config_cache: join(home, "cache") };
  for (const name of NPM_PASSTHROUGH) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** The package's integrity as npm wrote it into the lockfile it generated. */
async function observedIntegrity(dir: string, pkg: string): Promise<string> {
  const unreadable = (why: string): McpInstallError =>
    new McpInstallError("integrity_unreadable", `Could not read ${pkg}'s integrity from npm's lockfile: ${why}.`);
  let lock: { packages?: Record<string, { integrity?: unknown } | undefined> };
  try {
    lock = JSON.parse(await readFile(join(dir, LOCKFILE), "utf8")) as typeof lock;
  } catch {
    throw unreadable("the lockfile is missing or invalid");
  }
  const integrity = lock.packages?.[`node_modules/${pkg}`]?.integrity;
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) throw unreadable("it records no sha512 for the package");
  return integrity;
}

/**
 * The executable of the package, checked to be inside the install. The bin map
 * comes from the package's own `package.json`, which is third-party data: a
 * path that climbs out, or a link that points outside, is refused.
 */
async function resolveEntry(
  dir: string,
  request: InstallRequest,
  nodeVersion: string = process.versions.node,
): Promise<Pick<InstalledServer, "dir" | "entry" | "command" | "args" | "nodeMismatch">> {
  const pkgDir = join(dir, "node_modules", ...request.package.split("/"));
  let manifest: { bin?: unknown; engines?: unknown };
  try {
    manifest = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8")) as { bin?: unknown; engines?: unknown };
  } catch {
    throw new McpInstallError("bin_missing", `${request.package} has no readable package.json after install.`);
  }
  const unscoped = request.package.split("/").pop() ?? request.package;
  const bins: Record<string, string> =
    typeof manifest.bin === "string"
      ? { [unscoped]: manifest.bin }
      : manifest.bin !== null && typeof manifest.bin === "object"
        ? Object.fromEntries(Object.entries(manifest.bin).filter((e): e is [string, string] => typeof e[1] === "string"))
        : {};
  const names = Object.keys(bins);
  if (names.length === 0) throw new McpInstallError("bin_missing", `${request.package} declares no executable.`);

  let chosen: string;
  if (request.bin !== undefined) {
    if (!names.includes(request.bin)) {
      throw new McpInstallError("bin_missing", `${request.package} has no executable "${request.bin}"; it has: ${names.join(", ")}.`);
    }
    chosen = request.bin;
  } else if (names.length === 1 && names[0] !== undefined) {
    chosen = names[0];
  } else {
    throw new McpInstallError("bin_ambiguous", `${request.package} has several executables (${names.join(", ")}); name the one to run.`);
  }

  const relative = bins[chosen] as string;
  let entry: string;
  let root: string;
  try {
    root = await realpath(dir);
    entry = await realpath(join(pkgDir, relative));
  } catch {
    throw new McpInstallError("bin_missing", `The executable "${chosen}" of ${request.package} is not in the install.`);
  }
  if (!entry.startsWith(root + sep)) {
    throw new McpInstallError("bin_unsafe", `The executable "${chosen}" of ${request.package} points outside its install; refusing to run it.`);
  }
  const nodeMismatch = engineMismatch(manifest.engines, nodeVersion);
  return (await isNodeScript(entry))
    ? { dir: root, entry, command: process.execPath, args: [entry], nodeMismatch }
    : { dir: root, entry, command: entry, args: [], nodeMismatch };
}

/** The declared `engines.node` when the running Node is outside it; nothing when it fits or cannot be read. */
function engineMismatch(engines: unknown, running: string): NodeMismatch | undefined {
  const range = engines !== null && typeof engines === "object" ? (engines as { node?: unknown }).node : undefined;
  if (typeof range !== "string") return undefined;
  // Third-party text that reaches a log line and the owner's screen: bounded.
  return nodeRangeAllows(range, running) === false ? { required: range.slice(0, 80), running } : undefined;
}

/** A `.js` file, or one whose shebang names node (npm bins often have no extension). */
async function isNodeScript(path: string): Promise<boolean> {
  if (/\.[cm]?js$/.test(path)) return true;
  const handle = await open(path, "r").catch(() => undefined);
  if (handle === undefined) return false;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(120), 0, 120, 0);
    const first = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0] ?? "";
    return first.startsWith("#!") && /\bnode\b/.test(first);
  } finally {
    await handle.close();
  }
}
