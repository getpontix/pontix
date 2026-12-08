import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adapterMappersPath,
  describeInstall,
  discoverAdapterIds,
  layerWins,
  loadAdapter,
  moduleLayerDir,
  resolveAdapterEntry,
} from "./registry.js";

/**
 * The module layer: a newer copy of an adapter the image already has, kept in
 * the data volume. The baked copy here is a built `adapters/<id>` in a temp
 * workspace; the layer is a temp directory handed in through `env`, so nothing
 * touches `process.env` or this package's `node_modules`.
 */
const ID = "layerfix";
let root: string;
let layer: string;
let env: Record<string, string>;

const adapterSource = (tag: string): string =>
  `export default { id: ${JSON.stringify(ID)}, tag: ${JSON.stringify(tag)}, tools: [], createSession: async () => ({}) };\n`;

/** The baked copy: a built workspace adapter at `version`. */
const bake = (version: string | null): void => {
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-workspace" }));
  const dir = join(root, "adapters", ID);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: `@pontix/adapter-${ID}`,
      type: "module",
      main: "./dist/index.js",
      ...(version === null ? {} : { version }),
    }),
  );
  writeFileSync(join(dir, "dist", "index.js"), adapterSource("baked"));
};

/** One layer version directory, plus its `active.json` entry unless `activate` is false. */
const layered = (
  version: string,
  { name = `@pontix/adapter-${ID}`, manifestVersion = version, activate = true, id = ID } = {},
): string => {
  const dir = join(layer, `adapter-${id}@${version}`);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, version: manifestVersion, type: "module" }),
  );
  writeFileSync(join(dir, "dist", "index.js"), adapterSource(`layer-${version}`));
  if (activate) writeFileSync(join(layer, "active.json"), JSON.stringify({ [id]: version }));
  return dir;
};

const resolved = (): ReturnType<typeof resolveAdapterEntry> => resolveAdapterEntry(ID, root, env);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pontix-layer-"));
  layer = join(root, "modules");
  mkdirSync(layer);
  env = { PONTIX_MODULES_DIR: layer };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("moduleLayerDir", () => {
  it("prefers PONTIX_MODULES_DIR, then PONTIX_DATA_DIR/modules, then nothing", () => {
    expect(moduleLayerDir({ PONTIX_MODULES_DIR: "/m", PONTIX_DATA_DIR: "/d" })).toBe("/m");
    expect(moduleLayerDir({ PONTIX_DATA_DIR: "/d" })).toBe(join("/d", "modules"));
    expect(moduleLayerDir({})).toBeUndefined();
    expect(moduleLayerDir({ PONTIX_MODULES_DIR: "", PONTIX_DATA_DIR: "" })).toBeUndefined();
  });
});

describe("layerWins", () => {
  it("is true only for a strictly newer release", () => {
    expect(layerWins("1.2.4", "1.2.3")).toBe(true);
    expect(layerWins("1.10.0", "1.9.9")).toBe(true);
    expect(layerWins("2.0.0", "1.99.99")).toBe(true);
    expect(layerWins("1.2.3", "1.2.3")).toBe(false);
    expect(layerWins("1.2.2", "1.2.3")).toBe(false);
    expect(layerWins("0.9.0", "1.0.0")).toBe(false);
  });

  it("uses the layer when the baked version is unknown, never for a non-release layer", () => {
    expect(layerWins("1.0.0", null)).toBe(true);
    expect(layerWins("1.0.0-rc.1", null)).toBe(false);
    expect(layerWins("1.0.0", "1.0.0-rc.1")).toBe(false);
  });
});

describe("resolveAdapterEntry with a module layer", () => {
  it("uses a strictly newer layer entry", async () => {
    bake("1.0.0");
    const dir = layered("1.1.0");
    const entry = resolved();
    expect(entry.source).toBe("layer");
    expect(entry.version).toBe("1.1.0");
    expect(entry.path.startsWith(realpathSync(dir))).toBe(true);

    const adapter = (await loadAdapter(ID, root, env)) as unknown as { tag: string };
    expect(adapter.tag).toBe("layer-1.1.0");
  });

  it("keeps the baked copy when the layer is equal or older", () => {
    bake("1.1.0");
    layered("1.1.0");
    expect(resolved().source).toBe("checkout");
    layered("1.0.0");
    expect(resolved().source).toBe("checkout");
  });

  it("uses the layer when the baked version cannot be read", () => {
    bake(null);
    layered("0.0.1");
    expect(resolved().source).toBe("layer");
  });

  it("ignores a malformed active.json", () => {
    bake("1.0.0");
    layered("1.1.0");
    for (const body of ["{not json", "[]", "null", '"1.1.0"', "42", ""]) {
      writeFileSync(join(layer, "active.json"), body);
      expect(resolved().source).toBe("checkout");
    }
  });

  it("ignores a missing active.json and a missing layer directory", () => {
    bake("1.0.0");
    layered("1.1.0", { activate: false });
    expect(resolved().source).toBe("checkout");
    expect(resolveAdapterEntry(ID, root, { PONTIX_MODULES_DIR: join(root, "nope") }).source).toBe(
      "checkout",
    );
  });

  it("ignores a version that is not a plain release", () => {
    bake("1.0.0");
    for (const version of ["1.1.0-rc.1", "1.1", "^1.1.0", "1.1.0+build", "../1.1.0", 5, null]) {
      writeFileSync(join(layer, "active.json"), JSON.stringify({ [ID]: version }));
      expect(resolved().source).toBe("checkout");
    }
  });

  it("ignores an entry whose id is not an id", () => {
    bake("1.0.0");
    writeFileSync(join(layer, "active.json"), JSON.stringify({ "../evil": "1.1.0", [ID]: "1.0.5" }));
    // The id that is valid but has no directory costs only itself.
    expect(resolved().source).toBe("checkout");
    expect(() => resolveAdapterEntry("../evil", root, env)).toThrow(/not a module id/);
  });

  it("ignores an active version whose directory is missing", () => {
    bake("1.0.0");
    writeFileSync(join(layer, "active.json"), JSON.stringify({ [ID]: "1.1.0" }));
    expect(resolved().source).toBe("checkout");
  });

  it("ignores a package whose name or version disagrees with its directory", () => {
    bake("1.0.0");
    layered("1.1.0", { name: "@pontix/adapter-other" });
    expect(resolved().source).toBe("checkout");
    rmSync(join(layer, `adapter-${ID}@1.1.0`), { recursive: true });
    layered("1.1.0", { manifestVersion: "9.9.9" });
    expect(resolved().source).toBe("checkout");
  });

  it("ignores an entrypoint that is missing", () => {
    bake("1.0.0");
    const dir = layered("1.1.0");
    rmSync(join(dir, "dist"), { recursive: true });
    expect(resolved().source).toBe("checkout");
  });

  it("ignores an entrypoint that escapes its directory through a symlink or `..`", () => {
    bake("1.0.0");
    const outside = join(root, "outside.js");
    writeFileSync(outside, adapterSource("escaped"));

    const dir = layered("1.1.0");
    rmSync(join(dir, "dist", "index.js"));
    symlinkSync(outside, join(dir, "dist", "index.js"));
    expect(resolved().source).toBe("checkout");

    rmSync(join(layer, `adapter-${ID}@1.1.0`), { recursive: true });
    const dotted = layered("1.1.0");
    writeFileSync(
      join(dotted, "package.json"),
      JSON.stringify({ name: `@pontix/adapter-${ID}`, version: "1.1.0", main: "../../outside.js" }),
    );
    expect(resolved().source).toBe("checkout");
  });

  it("ignores a version directory that is itself a symlink out of the layer", () => {
    bake("1.0.0");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(join(elsewhere, "dist"), { recursive: true });
    writeFileSync(
      join(elsewhere, "package.json"),
      JSON.stringify({ name: `@pontix/adapter-${ID}`, version: "1.1.0", type: "module" }),
    );
    writeFileSync(join(elsewhere, "dist", "index.js"), adapterSource("elsewhere"));
    symlinkSync(elsewhere, join(layer, `adapter-${ID}@1.1.0`));
    writeFileSync(join(layer, "active.json"), JSON.stringify({ [ID]: "1.1.0" }));
    expect(resolved().source).toBe("checkout");
  });

  it("behaves exactly as before when no layer is configured", () => {
    bake("1.0.0");
    layered("1.1.0");
    expect(resolveAdapterEntry(ID, root, {}).source).toBe("checkout");
    expect(describeInstall(ID, root, {}).install).toBe("checkout");
  });

  it("never adds an id: an adapter only in the layer is not found or discovered", () => {
    bake("1.0.0");
    const only = "onlylayer";
    layered("2.0.0", { id: only, name: `@pontix/adapter-${only}` });
    expect(() => resolveAdapterEntry(only, root, env)).toThrow(/not installed/);
    expect(discoverAdapterIds(root)).not.toContain(only);
    expect(discoverAdapterIds(root)).toContain(ID);
  });

  it("keeps mappers.json next to the layer copy", () => {
    bake("1.0.0");
    const dir = layered("1.1.0");
    expect(adapterMappersPath(ID, root, env)).toBe(join(realpathSync(dir), "mappers.json"));
  });

  it("reports a layer entry in describeInstall, with the baked version", () => {
    bake("1.0.0");
    layered("1.1.0");
    const install = describeInstall(ID, root, env);
    expect(install).toMatchObject({
      package: `@pontix/adapter-${ID}`,
      version: "1.1.0",
      install: "layer",
      installRoot: null,
      imageVersion: "1.0.0",
    });
  });
});
