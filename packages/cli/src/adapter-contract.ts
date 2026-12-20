import { existsSync, readFileSync, readdirSync, type Dirent } from "node:fs";
import { dirname, join } from "node:path";
import type { AdapterCategory } from "@pontix/core";

/**
 * What an adapter is allowed to depend on, and the reason the list is this
 * short.
 *
 * An adapter is arbitrary code loaded into the operator's process, beside every
 * other adapter's credentials. pontix is meant to accept connectors written by
 * people the operator has never met, so installing one must not also mean
 * installing whatever that author chose to depend on: a third party does not
 * need to write `fetch` in their adapter, only to declare a dependency that
 * does.
 *
 * Core therefore hands over everything an adapter may use, `zod` included — see
 * `packages/core/src/zod.ts`. That leaves reviewing a connector a question
 * about one package rather than about a dependency tree.
 *
 * **Core is a peer dependency, never a regular one.** The host checks
 * `error instanceof PontixError`; with core as a regular dependency, a version
 * skew between the CLI and a connector installs a second copy of core, and that
 * check silently fails across the two. A peer is resolved to the one copy the
 * host already holds. So an adapter declares no `dependencies` at all, and its
 * `peerDependencies` hold `@pontix/core` alone.
 *
 * **The rule only moves one way.** Loosening it later breaks nobody; tightening
 * it later breaks everyone who already installed a plugin. When a connector
 * genuinely needs a library, the answer is to add it to core deliberately, or
 * to widen this list on purpose — never to let one adapter bring its own.
 */
export const ALLOWED_ADAPTER_DEPENDENCIES: readonly string[] = ["@pontix/core"];

/**
 * The few libraries a named adapter may bring, because its protocol cannot be
 * spoken without one.
 *
 * An exception, not a loosening: it names an adapter id and the exact packages
 * that adapter may depend on, so every other adapter stays under the strict
 * list above. Each entry owes a reason here, and none of them is a precedent
 * for the next request.
 *
 * - `telegram` -> `@mtcute/core`, `@mtcute/wasm`, `@fuman/node`, `@fuman/net`:
 *   Telegram's user API is MTProto, a binary protocol with its own encryption
 *   and handshake. There is no HTTP endpoint to call through `session.http`, so
 *   the adapter needs a protocol library. These four are that library without
 *   `@mtcute/node`, which hard-depends on `better-sqlite3` (a native module with
 *   an install script) and cannot go into the module layer. None of them, nor
 *   anything they pull in, has native code or an install script.
 *
 * Whatever is listed here must be pinned to an exact version in the manifest
 * (no `^`, no `~`, no range, no tag): the operator reviewed one version of code
 * that runs beside their credentials, and a range would let a later one in.
 */
export const ADAPTER_DEPENDENCY_EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {
  telegram: ["@fuman/net", "@fuman/node", "@mtcute/core", "@mtcute/wasm"],
};

/** `1.2.3`, with an optional prerelease; no range operator, no tag, no `workspace:`. */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function declaredVersion(manifest: unknown, field: string, name: string): unknown {
  if (typeof manifest !== "object" || manifest === null) return undefined;
  const declared = (manifest as Record<string, unknown>)[field];
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) return undefined;
  return (declared as Record<string, unknown>)[name];
}

function keysOf(manifest: unknown, field: string): readonly string[] {
  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) return [];
  const declared = (manifest as Record<string, unknown>)[field];
  if (typeof declared !== "object" || declared === null || Array.isArray(declared)) return [];
  return Object.keys(declared);
}

/**
 * The runtime dependencies a manifest declares that the contract does not allow.
 *
 * Every `dependencies` entry offends, `@pontix/core` included: it belongs in
 * `peerDependencies`, where one core is shared with the host. A peer offends
 * only when it is not core.
 *
 * The exception is `ADAPTER_DEPENDENCY_EXCEPTIONS`: given the adapter's id, a
 * library listed for it is not an offender, provided its version is exact.
 *
 * `devDependencies` is not judged. It never reaches the operator's process — it
 * is what the adapter's own tests and build need — and policing it would forbid
 * an adapter from having tests at all.
 *
 * Anything that is not a dependency map reads as declaring nothing. That is the
 * safe direction here: this answers "what is forbidden", and a malformed
 * manifest is caught by the loader, which has to resolve an entrypoint from it.
 */
export function offendingDependencies(manifest: unknown, adapterId?: string): readonly string[] {
  // `hasOwn`, so an id such as `constructor` cannot reach a prototype member.
  const excepted =
    adapterId !== undefined && Object.hasOwn(ADAPTER_DEPENDENCY_EXCEPTIONS, adapterId)
      ? (ADAPTER_DEPENDENCY_EXCEPTIONS[adapterId] ?? [])
      : [];
  // An excepted library passes only when pinned exactly; otherwise it offends
  // like any other, and by name, so the fix is obvious.
  const allowed = (name: string, field: string): boolean =>
    excepted.includes(name) && EXACT_VERSION.test(String(declaredVersion(manifest, field, name) ?? ""));

  const regular = keysOf(manifest, "dependencies").filter(
    (name) => !allowed(name, "dependencies"),
  );
  const peers = keysOf(manifest, "peerDependencies").filter(
    (name) => !ALLOWED_ADAPTER_DEPENDENCIES.includes(name) && !allowed(name, "peerDependencies"),
  );
  return [...new Set([...regular, ...peers])].sort();
}

/**
 * Whether a manifest fails to declare core as a peer. An adapter that imports
 * `@pontix/core/adapter` without declaring it only works by accident of hoisting.
 */
export function lacksCorePeer(manifest: unknown): boolean {
  return !keysOf(manifest, "peerDependencies").includes("@pontix/core");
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

/**
 * The entry an adapter imports, and the one it must not.
 *
 * `@pontix/core` is the host's surface: it carries `SecretStore`, the key
 * resolution that opens it and the environment resolution that fills it. An
 * adapter reaching it could read every other connector's credentials off disk,
 * with no environment left to scrub. `@pontix/core/adapter` is the same
 * package without that half — see `packages/core/src/adapter-api.ts`.
 */
export const ADAPTER_IMPORT_ENTRY = "@pontix/core/adapter";
export const HOST_IMPORT_ENTRY = "@pontix/core";

/**
 * Matches the host entry only where it is actually being imported: a static
 * `from`, a dynamic `import()`, or a `require()`. A comment or a doc string
 * naming the package is prose, and failing a connector over prose would teach
 * people to word their comments around a check rather than to respect it.
 */
const HOST_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(['"])@pontix\/core\1/g;

/**
 * Where a source file imports the host entry, as 1-based line numbers.
 *
 * **What this cannot see**, and the reason it is a check rather than a
 * guarantee: a computed specifier. `await import("@pontix" + "/core")`
 * resolves at runtime and no static pass catches it, because the string does
 * not exist until it runs. Node will resolve it too, whatever the adapter's
 * manifest says, since the package is in the tree for the host's sake.
 *
 * So this catches the ordinary case and makes the boundary visible. Preventing
 * the deliberate one needs the adapter in its own process, which is a separate
 * and much larger piece of work.
 */
export function hostImportLines(source: string): readonly number[] {
  const lines: number[] = [];
  for (const match of source.matchAll(HOST_IMPORT)) {
    lines.push(source.slice(0, match.index).split("\n").length);
  }
  return lines;
}

/** Every `.ts` file under an adapter's `src`, tests included. */
export function adapterSourceFiles(adaptersDir: string): readonly string[] {
  const found: string[] = [];

  const walk = (dir: string): void => {
    let entries: readonly Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) found.push(path);
    }
  };

  for (const directory of readdirSync(adaptersDir).sort()) walk(join(adaptersDir, directory, "src"));
  return found;
}

/**
 * The categories a connector may declare, one entry per `AdapterCategory`.
 *
 * A record rather than an array so the compiler refuses a build in which core
 * gained a category this list forgot: the live catalog reads `pontix.category`
 * from the registry, and a slug nobody can label would show up raw.
 */
const CATEGORIES: Readonly<Record<AdapterCategory, true>> = {
  supermarket: true,
  marketplace: true,
  sport: true,
  telco: true,
  delivery: true,
  utility: true,
  transport: true,
  calendar: true,
  messaging: true,
  jobs: true,
  developer: true,
  infrastructure: true,
  search: true,
  productivity: true,
  other: true,
};

export const ADAPTER_CATEGORIES: readonly string[] = Object.keys(CATEGORIES);

/**
 * The raster types a connector's icon may be. SVG is absent on purpose: the
 * panel serves a fetched icon from its own origin, and an SVG there can carry
 * script.
 */
export const ICON_EXTENSIONS: readonly string[] = ["png", "ico", "webp", "jpg", "jpeg"];

/** An `https:` URL, no credentials, whose path ends in a raster extension. */
export function isIconUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  const extension = url.pathname.split(".").pop()?.toLowerCase();
  return extension !== undefined && ICON_EXTENSIONS.includes(extension);
}

/**
 * What is wrong with a manifest's `pontix` field, or nothing.
 *
 * The panel's live catalog lists a connector from its published `latest`
 * manifest alone, so `pontix.displayName` and `pontix.category` are what a
 * person sees before installing. `pontix.icon` is where the panel downloads the
 * service's own icon from at runtime, because third-party marks are never
 * redistributed in this repository or its packages. All three are required of
 * the adapters in this
 * repository even though the panel tolerates their absence from a third party.
 * The category must be one the panel can label, so it is held to the closed
 * vocabulary core declares.
 */
export function pontixMetadataProblems(manifest: unknown): readonly string[] {
  const field =
    typeof manifest === "object" && manifest !== null && !Array.isArray(manifest)
      ? (manifest as Record<string, unknown>)["pontix"]
      : undefined;
  if (typeof field !== "object" || field === null || Array.isArray(field)) {
    return ['"pontix" must be an object with displayName, category and icon'];
  }

  const { displayName, category, icon, descriptions } = field as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof displayName !== "string" || displayName.trim() === "" || displayName.length > 60) {
    problems.push("pontix.displayName must be a non-empty string of at most 60 characters");
  }
  if (typeof category !== "string" || !ADAPTER_CATEGORIES.includes(category)) {
    problems.push(`pontix.category must be one of ${ADAPTER_CATEGORIES.join(", ")}`);
  }
  if (!isIconUrl(icon)) {
    problems.push(
      `pontix.icon must be an https URL whose path ends in ${ICON_EXTENSIONS.map((e) => `.${e}`).join(", ")} (never SVG)`,
    );
  }
  // Optional here (the field predates it); `officialDescriptionProblems` is what asks for it.
  if (descriptions !== undefined) {
    const shapely =
      typeof descriptions === "object" &&
      descriptions !== null &&
      !Array.isArray(descriptions) &&
      Object.entries(descriptions).every(
        ([locale, text]) =>
          /^[a-z]{2}(-[A-Z]{2})?$/.test(locale) &&
          typeof text === "string" &&
          text.trim() !== "" &&
          text.length <= 300,
      );
    if (!shapely) {
      problems.push(
        "pontix.descriptions must map locales such as en or pt-BR to non-empty strings of at most 300 characters",
      );
    }
  }
  return problems;
}

/**
 * What a published connector's tile needs: a short sentence in English and in
 * Spanish, the languages the panel speaks. Asked of every adapter that ships,
 * and of the template so a copy starts with both.
 */
export function officialDescriptionProblems(manifest: unknown): readonly string[] {
  const field =
    typeof manifest === "object" && manifest !== null && !Array.isArray(manifest)
      ? (manifest as Record<string, unknown>)["pontix"]
      : undefined;
  const descriptions =
    typeof field === "object" && field !== null ? (field as Record<string, unknown>)["descriptions"] : undefined;
  const record =
    typeof descriptions === "object" && descriptions !== null ? (descriptions as Record<string, unknown>) : {};
  return ["en", "es"].flatMap((locale) => {
    const text = record[locale];
    if (typeof text !== "string" || text.trim() === "") return [`pontix.descriptions.${locale} is required`];
    return text.length > 120 ? [`pontix.descriptions.${locale} should be one short sentence (at most 120 characters)`] : [];
  });
}

/**
 * Whether an adapter directory ships to npm: not a `_` folder (`_template`,
 * `_parked`) and not `private`. These are the adapters `release.yml` discovers.
 */
export function isPublishableAdapter(directory: string, manifest: unknown): boolean {
  if (directory.startsWith("_")) return false;
  const isPrivate =
    typeof manifest === "object" && manifest !== null && (manifest as Record<string, unknown>)["private"] === true;
  return !isPrivate;
}

/**
 * What is wrong with an adapter's identity, or nothing.
 *
 * The CLI serves `adapters/<dir>` only when the package is called
 * `@pontix/adapter-<dir>`, and every tool is prefixed with the adapter's own
 * `id`. A copy of the template that kept `id: "template"` is still found by
 * `pontix inspect`, but under the wrong id, so the three names must agree.
 */
export function adapterIdentityProblems(directory: string, manifest: unknown, id: unknown): readonly string[] {
  const name =
    typeof manifest === "object" && manifest !== null ? (manifest as Record<string, unknown>)["name"] : undefined;
  const problems: string[] = [];
  if (name !== `@pontix/adapter-${directory}`) {
    problems.push(`package name is ${JSON.stringify(name)}, expected "@pontix/adapter-${directory}"`);
  }
  if (id !== directory) {
    problems.push(`ADAPTER_ID is ${JSON.stringify(id)}, expected "${directory}" (the directory name)`);
  }
  return problems;
}

/**
 * What is wrong with an adapter's release-please registration, or nothing: an
 * entry in `release-please-config.json` and one in
 * `.release-please-manifest.json` whose version is the package's own. Without
 * both, release-please never releases the adapter and `release.yml` has nothing
 * to publish.
 */
export function releaseRegistrationProblems(
  directory: string,
  manifest: unknown,
  config: unknown,
  versions: unknown,
): readonly string[] {
  const key = `adapters/${directory}`;
  const packages =
    typeof config === "object" && config !== null ? (config as Record<string, unknown>)["packages"] : undefined;
  const registered =
    typeof packages === "object" && packages !== null && Object.hasOwn(packages, key);
  const problems: string[] = [];
  if (!registered) problems.push(`release-please-config.json has no packages["${key}"] entry`);

  const recorded =
    typeof versions === "object" && versions !== null && Object.hasOwn(versions, key)
      ? (versions as Record<string, unknown>)[key]
      : undefined;
  const own =
    typeof manifest === "object" && manifest !== null ? (manifest as Record<string, unknown>)["version"] : undefined;
  if (recorded === undefined) {
    problems.push(`.release-please-manifest.json has no "${key}" entry`);
  } else if (recorded !== own) {
    problems.push(
      `.release-please-manifest.json has "${key}": ${JSON.stringify(recorded)} but package.json is ${JSON.stringify(own)}`,
    );
  }
  return problems;
}
