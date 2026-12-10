import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildManifest, closureFor, isPlainRegistryVersion, type Closure } from "../../../scripts/pack-deps.mjs";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const sha = (seed: string): string => `sha512-${Buffer.from(seed.padEnd(64, "x")).toString("base64").replace(/=+$/, "")}==`;

// A small lockfile in pnpm's v9 shape: two levels, two versions of one library, a peer suffix.
const LOCK = `
lockfileVersion: '9.0'
importers:
  adapters/demo:
    dependencies:
      '@scope/top':
        specifier: 1.0.0
        version: 1.0.0(peer@3.0.0)
    devDependencies:
      '@pontix/core':
        specifier: workspace:^
        version: link:../../packages/core
  adapters/plain:
    devDependencies:
      '@pontix/core':
        specifier: workspace:^
        version: link:../../packages/core
  adapters/gitdep:
    dependencies:
      thing:
        specifier: github:a/b
        version: https://codeload.github.com/a/b/tar.gz/abc
packages:
  '@scope/top@1.0.0':
    resolution: {integrity: ${sha("top")}}
  mid@2.0.0:
    resolution: {integrity: ${sha("mid")}, tarball: https://registry.npmjs.org/mid/-/mid-2.0.0.tgz}
  leaf@1.0.0:
    resolution: {integrity: ${sha("leaf1")}}
  leaf@2.0.0:
    resolution: {integrity: ${sha("leaf2")}}
  peer@3.0.0:
    resolution: {integrity: ${sha("peer")}}
    os: [linux]
    libc: [glibc]
snapshots:
  '@scope/top@1.0.0(peer@3.0.0)':
    dependencies:
      mid: 2.0.0
      leaf: 1.0.0
    optionalDependencies:
      peer: 3.0.0
  mid@2.0.0:
    dependencies:
      leaf: 2.0.0
  leaf@1.0.0: {}
  leaf@2.0.0: {}
  peer@3.0.0: {}
`;

describe("pack-deps: the closure from a lockfile", () => {
  it("lists every runtime package once, with exact versions, integrity and its own edges", () => {
    const closure = closureFor(parse(LOCK), "adapters/demo");

    expect(closure.direct).toEqual({ "@scope/top": "1.0.0" });
    expect(closure.dependencies.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      "@scope/top@1.0.0",
      "leaf@1.0.0",
      "leaf@2.0.0",
      "mid@2.0.0",
      "peer@3.0.0",
    ]);
    const top = closure.dependencies[0];
    expect(top).toEqual({
      name: "@scope/top",
      version: "1.0.0",
      integrity: sha("top"),
      dependencies: { leaf: "1.0.0", mid: "2.0.0" },
      optionalDependencies: { peer: "3.0.0" },
    });
    expect(closure.dependencies.find((entry) => entry.name === "mid")?.tarball).toBe("https://registry.npmjs.org/mid/-/mid-2.0.0.tgz");
    expect(closure.dependencies.find((entry) => entry.name === "peer")).toMatchObject({ os: ["linux"], libc: ["glibc"] });
    expect(JSON.stringify(closure)).not.toContain("@pontix/core");
  });

  it("is empty for an adapter with no third-party dependency, and is deterministic", () => {
    expect(closureFor(parse(LOCK), "adapters/plain")).toEqual({ direct: {}, dependencies: [] });
    expect(JSON.stringify(closureFor(parse(LOCK), "adapters/demo"))).toBe(JSON.stringify(closureFor(parse(LOCK), "adapters/demo")));
  });

  it("refuses a package the lockfile does not pin by integrity, and an unknown importer", () => {
    expect(() => closureFor(parse(LOCK), "adapters/gitdep")).toThrow(/not a plain registry version/);
    expect(() => closureFor(parse(LOCK), "adapters/missing")).toThrow(/not an importer/);

    const noIntegrity = parse(LOCK.replace(`integrity: ${sha("mid")}, `, ""));
    expect(() => closureFor(noIntegrity, "adapters/demo")).toThrow(/no sha512 integrity/);

    const foreign = parse(LOCK.replace("https://registry.npmjs.org/mid", "https://evil.example/mid"));
    expect(() => closureFor(foreign, "adapters/demo")).toThrow(/not registry\.npmjs\.org/);
  });
});

describe("pack-deps: a dependency the lockfile does not describe", () => {
  it("throws instead of silently cutting the closure short", () => {
    const lock = parse(LOCK);
    delete lock.snapshots["mid@2.0.0"];
    expect(() => closureFor(lock, "adapters/demo")).toThrow(/no snapshots entry for mid@2\.0\.0/);
  });
});

describe("pack-deps: isPlainRegistryVersion", () => {
  it.each(["1.0.0", "0.32.8", "1.2.3-beta.1", "1.0.0+build.5"])("accepts %s", (version) => {
    expect(isPlainRegistryVersion(version)).toBe(true);
  });

  it.each([
    "link:../core",
    "file:../x",
    "workspace:^",
    "github:a/b",
    "git+https://github.com/a/b.git",
    "https://codeload.github.com/a/b/tar.gz/abc",
    "npm:other@1.0.0",
    "foo@1.0.0",
    "^1.0.0",
    "latest",
    "1.0",
    "",
  ])("refuses %s", (version) => {
    expect(isPlainRegistryVersion(version)).toBe(false);
  });
});

describe("pack-deps: the manifest of a package directory", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function repoWith(files: string[]): { repoRoot: string; directory: string } {
    const repoRoot = mkdtempSync(join(tmpdir(), "pontix-packdeps-"));
    roots.push(repoRoot);
    const directory = join(repoRoot, "adapters", "demo");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@pontix/adapter-demo", version: "1.2.3", files }));
    return { repoRoot, directory };
  }

  it("is the format-1 document naming the package and its version", () => {
    const { repoRoot, directory } = repoWith(["dist", "pontix-deps.json"]);
    const manifest = JSON.parse(buildManifest({ lockfileText: LOCK, directory, repoRoot })) as Record<string, unknown>;
    expect(manifest["format"]).toBe(1);
    expect(manifest["package"]).toBe("@pontix/adapter-demo");
    expect(manifest["version"]).toBe("1.2.3");
    expect(manifest["direct"]).toEqual({ "@scope/top": "1.0.0" });
    expect((manifest["dependencies"] as unknown[]).length).toBe(5);
  });

  it("refuses a package whose `files` would leave the manifest out of the signed tarball", () => {
    const { repoRoot, directory } = repoWith(["dist"]);
    expect(() => buildManifest({ lockfileText: LOCK, directory, repoRoot })).toThrow(/must list "pontix-deps\.json"/);
  });
});

describe("pack-deps on this repository", () => {
  it("pins telegram's protocol libraries with their integrity, and no native module, in a closed closure", () => {
    const manifest = JSON.parse(
      buildManifest({
        lockfileText: readFileSync(join(REPO, "pnpm-lock.yaml"), "utf8"),
        directory: join(REPO, "adapters", "telegram"),
        repoRoot: REPO,
      }),
    ) as Closure & { package: string };

    expect(manifest.package).toBe("@pontix/adapter-telegram");
    const declared = (JSON.parse(readFileSync(join(REPO, "adapters", "telegram", "package.json"), "utf8")) as { dependencies: Record<string, string> })
      .dependencies;
    expect(manifest.direct).toEqual(declared);
    const core = manifest.dependencies.find((entry) => entry.name === "@mtcute/core");
    expect(core?.version).toBe(declared["@mtcute/core"]);
    expect(core?.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    // The reason telegram dropped @mtcute/node: nothing native may ride along.
    expect(manifest.dependencies.map((entry) => entry.name)).not.toContain("better-sqlite3");
    expect(manifest.dependencies.map((entry) => entry.name)).not.toContain("@mtcute/node");

    const keys = new Set(manifest.dependencies.map((entry) => `${entry.name}@${entry.version}`));
    for (const entry of manifest.dependencies) {
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(entry.integrity).toMatch(/^sha512-/);
      for (const [name, version] of Object.entries(entry.dependencies)) expect(keys.has(`${name}@${version}`)).toBe(true);
    }
    expect(keys.has("@pontix/core@workspace")).toBe(false);
  });

  it("gives an adapter with no third-party dependency an empty closure", () => {
    const manifest = JSON.parse(
      buildManifest({
        lockfileText: readFileSync(join(REPO, "pnpm-lock.yaml"), "utf8"),
        directory: join(REPO, "adapters", "wallapop"),
        repoRoot: REPO,
      }),
    ) as Closure;
    expect(manifest).toMatchObject({ direct: {}, dependencies: [] });
  });
});
