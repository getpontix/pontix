#!/usr/bin/env node
/**
 * Writes `pontix-deps.json` into an adapter's directory, so that `pnpm pack`
 * puts it inside the tarball the release workflow signs.
 *
 * The file is the exact dependency closure of the adapter's runtime
 * dependencies (everything but `@pontix/core`, which is a peer the image
 * provides), taken from `pnpm-lock.yaml`: name, exact version, the lockfile's
 * `integrity` (sha512) and, when the lockfile has one, the tarball URL. The
 * panel's module-layer installer reads it from the verified tarball and
 * installs those, and only those, from the npm registry, refusing any
 * integrity mismatch. An adapter with no third-party dependency gets an empty
 * closure: every adapter ships the file, so its absence means "published
 * before this existed".
 *
 * Usage: `pnpm pack:deps adapters/telegram [adapters/wallapop ...]`
 *
 * Format (`format: 1`):
 *
 *     {
 *       "format": 1,
 *       "package": "@pontix/adapter-telegram",
 *       "version": "0.6.0",
 *       "direct": { "@mtcute/core": "0.32.8" },
 *       "dependencies": [
 *         {
 *           "name": "@mtcute/core",
 *           "version": "0.32.8",
 *           "integrity": "sha512-...",
 *           "tarball": "https://registry.npmjs.org/...",   // only when the lockfile has one
 *           "os": ["linux"], "cpu": ["x64"], "libc": ["glibc"],  // only when the lockfile restricts it
 *           "dependencies": { "@mtcute/core": "0.32.8" },   // its required edges, exact versions
 *           "optionalDependencies": { "fsevents": "2.3.3" } // its optional edges, only when it has some
 *         }
 *       ]
 *     }
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const MANIFEST_FILE = "pontix-deps.json";
export const FORMAT = 1;

/** Drops the peer-dependency suffix pnpm appends to a lockfile version: `1.0.0(react@18.0.0)`. */
const bare = (version) => String(version).replace(/\(.*$/, "");

/** A version a registry serves: not a link, file, workspace, git or URL source, not an alias, not a tag. */
export function isPlainRegistryVersion(version) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(String(version));
}

function unsupported(name, version, why) {
  return new Error(`pack-deps: ${name}@${version} ${why}; the module layer can only install registry packages pinned by integrity`);
}

/**
 * The closure of `importer`'s runtime dependencies in a parsed lockfile.
 * Returns `{ direct, dependencies }`, both deterministic.
 */
export function closureFor(lock, importer) {
  const entry = lock?.importers?.[importer];
  if (entry === undefined) throw new Error(`pack-deps: ${importer} is not an importer in pnpm-lock.yaml`);
  const packages = lock.packages ?? {};
  const snapshots = lock.snapshots ?? {};

  const rootEdges = { ...(entry.dependencies ?? {}), ...(entry.optionalDependencies ?? {}) };
  const direct = {};
  const queue = [];
  for (const [name, spec] of Object.entries(rootEdges)) {
    const version = bare(spec.version);
    if (!isPlainRegistryVersion(version)) {
      throw unsupported(name, version, "is not a plain registry version");
    }
    direct[name] = version;
    queue.push([name, String(spec.version)]);
  }

  /** Keyed by `name@version`; the peer-suffixed variants of one version merge. */
  const found = new Map();
  const seen = new Set();
  while (queue.length > 0) {
    const [name, spec] = queue.shift();
    const key = `${name}@${spec}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const version = bare(spec);
    const meta = packages[`${name}@${version}`];
    const integrity = meta?.resolution?.integrity;
    if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
      throw unsupported(name, version, "has no sha512 integrity in the lockfile (git, directory or tarball URL source?)");
    }
    const tarball = meta.resolution.tarball;
    if (tarball !== undefined && !/^https:\/\/registry\.npmjs\.org\//.test(tarball)) {
      throw unsupported(name, version, `resolves to ${tarball}, which is not registry.npmjs.org`);
    }

    const snapshot = snapshots[key];
    if (snapshot === undefined) {
      throw new Error(`pack-deps: ${name}@${version} has no snapshots entry for ${key} in the lockfile, so its own dependencies are unknown`);
    }
    // Required and optional edges stay apart: the installer skips a package this
    // platform cannot run only when the edge to it is optional.
    const edges = {};
    const optionalEdges = {};
    for (const [field, target] of [["dependencies", edges], ["optionalDependencies", optionalEdges]]) {
      for (const [dep, depSpec] of Object.entries(snapshot[field] ?? {})) {
        const depVersion = bare(depSpec);
        if (!isPlainRegistryVersion(depVersion)) {
          throw unsupported(dep, depVersion, "is not a plain registry version");
        }
        target[dep] = depVersion;
        queue.push([dep, String(depSpec)]);
      }
    }

    const id = `${name}@${version}`;
    const previous = found.get(id);
    if (previous !== undefined) {
      for (const [field, source] of [["dependencies", edges], ["optionalDependencies", optionalEdges]]) {
        for (const [dep, depVersion] of Object.entries(source)) {
          if (previous[field][dep] !== undefined && previous[field][dep] !== depVersion) {
            throw new Error(`pack-deps: ${id} resolves ${dep} to two versions depending on its peers; the layer cannot represent that`);
          }
          previous[field][dep] = depVersion;
        }
      }
      continue;
    }
    found.set(id, {
      name,
      version,
      integrity,
      ...(tarball === undefined ? {} : { tarball }),
      ...(Array.isArray(meta.os) ? { os: [...meta.os] } : {}),
      ...(Array.isArray(meta.cpu) ? { cpu: [...meta.cpu] } : {}),
      ...(Array.isArray(meta.libc) ? { libc: [...meta.libc] } : {}),
      dependencies: edges,
      optionalDependencies: optionalEdges,
    });
  }

  const sortKeys = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const dependencies = [...found.values()]
    .map(({ optionalDependencies, ...item }) => ({
      ...item,
      dependencies: sortKeys(item.dependencies),
      ...(Object.keys(optionalDependencies).length === 0 ? {} : { optionalDependencies: sortKeys(optionalDependencies) }),
    }))
    .sort((a, b) => (a.name === b.name ? (a.version < b.version ? -1 : a.version > b.version ? 1 : 0) : a.name < b.name ? -1 : 1));
  return { direct: sortKeys(direct), dependencies };
}

/** The manifest text for the package in `directory`, from the lockfile at `lockfilePath`. */
export function buildManifest({ lockfileText, directory, repoRoot }) {
  const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const importer = relative(repoRoot, resolve(directory)).split("\\").join("/");
  const { direct, dependencies } = closureFor(parse(lockfileText), importer);

  const files = Array.isArray(pkg.files) ? pkg.files : [];
  if (!files.includes(MANIFEST_FILE)) {
    throw new Error(`pack-deps: ${pkg.name} must list "${MANIFEST_FILE}" in package.json "files", or it will not be in the signed tarball`);
  }
  return `${JSON.stringify({ format: FORMAT, package: pkg.name, version: pkg.version, direct, dependencies }, null, 2)}\n`;
}

function main(argv) {
  if (argv.length === 0) {
    console.error("usage: pack-deps <adapter-dir> [<adapter-dir> ...]");
    return 2;
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const lockfileText = readFileSync(join(repoRoot, "pnpm-lock.yaml"), "utf8");
  for (const argument of argv) {
    const directory = resolve(argument);
    const text = buildManifest({ lockfileText, directory, repoRoot });
    writeFileSync(join(directory, MANIFEST_FILE), text);
    const count = JSON.parse(text).dependencies.length;
    console.log(`pack-deps: ${relative(process.cwd(), join(directory, MANIFEST_FILE)) || MANIFEST_FILE}: ${count} package${count === 1 ? "" : "s"}`);
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
