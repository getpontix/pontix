import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  adapterMappersPath,
  describeCliInstall,
  describeInstall,
  installRootOf,
  discoverAdapterIds,
  loadAdapter,
  resolveAdapterEntry,
} from "./registry.js";
import { plantInstalledFixture, type InstalledFixture } from "./testing/installed-fixtures.js";

/**
 * How a module is found and loaded.
 *
 * Both halves used to be untested, and both are the kind of code that fails
 * quietly: discovery that misses an adapter reports it as missing, and
 * resolution that trusts an id turns a name into a path. The fixtures below are
 * real directories with real entrypoints, because the whole question is what is
 * on disk — a mocked filesystem would only prove the mock agrees with itself.
 */
let root: string;

/**
 * Installed packages are resolved by Node from the CLI's own location, not from
 * the `from` a test passes, so a fixture that stands in for one has to live in
 * this package's real `node_modules/@pontix`. Each is removed afterwards,
 * whether or not the test passed.
 */
const planted: InstalledFixture[] = [];
const installed = (suffix: string, source: string): InstalledFixture => {
  const fixture = plantInstalledFixture(suffix, source);
  planted.push(fixture);
  return fixture;
};

/** A workspace root with an `adapters/` directory, as this repository has. */
const workspace = (): string => {
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture-workspace" }));
  const adapters = join(root, "adapters");
  mkdirSync(adapters, { recursive: true });
  return adapters;
};

/** One adapter directory. `built: false` leaves the sources with no `dist`. */
const adapter = (
  id: string,
  { name = `@pontix/adapter-${id}`, built = true, displayName = id } = {},
): void => {
  const dir = join(root, "adapters", id);
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, type: "module", main: "./dist/index.js" }),
  );
  if (!built) {
    rmSync(join(dir, "dist"), { recursive: true, force: true });
    return;
  }
  // A real ESM module, so `loadAdapter` imports it exactly as it would import a
  // connector somebody built.
  writeFileSync(
    join(dir, "dist", "index.js"),
    `export default {\n` +
      `  id: ${JSON.stringify(id)},\n` +
      `  displayName: ${JSON.stringify(displayName)},\n` +
      `  tools: [],\n` +
      `  createSession: async () => ({ healthcheck: async () => {}, close: async () => {} }),\n` +
      `};\n`,
  );
};

/** Somewhere below the workspace root, as `packages/cli/dist` is. */
const deepInside = (): string => {
  const dir = join(root, "packages", "cli", "dist");
  mkdirSync(dir, { recursive: true });
  return dir;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "conduit-registry-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const fixture of planted.splice(0)) fixture.remove();
});

describe("discovering modules", () => {
  it("finds an adapter built in the workspace that no package manager installed", () => {
    // The whole point of the directory source: `adapters/<id>` is built and
    // present, and nothing added it as a dependency of the CLI.
    workspace();
    adapter("fixture");

    expect(discoverAdapterIds(deepInside())).toContain("fixture");
  });

  it("skips an adapter nobody built, and keeps going", () => {
    // Listing it would promise a module that fails at `serve`, and throwing
    // over it would cost every other connector on the same disk.
    workspace();
    adapter("unbuilt", { built: false });
    adapter("fixture");

    const ids = discoverAdapterIds(deepInside());
    expect(ids).not.toContain("unbuilt");
    expect(ids).toContain("fixture");
  });

  it("survives a directory that is not a package at all", () => {
    workspace();
    mkdirSync(join(root, "adapters", "notes"), { recursive: true });
    mkdirSync(join(root, "adapters", "broken"), { recursive: true });
    writeFileSync(join(root, "adapters", "broken", "package.json"), "{ not json");
    adapter("fixture");

    expect(discoverAdapterIds(deepInside())).toEqual(["fixture"]);
  });

  it("ignores a directory whose package answers to another name", () => {
    // A copy of the scaffold that was never renamed. Serving it as `mything`
    // would prefix every tool with an id the adapter does not answer to.
    workspace();
    adapter("mything", { name: "@pontix/adapter-template" });

    expect(discoverAdapterIds(deepInside())).toEqual([]);
  });

  it("ignores an adapters directory that is not beside a workspace root", () => {
    // Without the manifest next to it, a walk that reaches a home directory
    // would adopt whatever `adapters` folder it found there.
    mkdirSync(join(root, "adapters"), { recursive: true });
    adapter("fixture");

    expect(discoverAdapterIds(deepInside())).toEqual([]);
  });

  it("never lists the scaffold this project ships", () => {
    // Real repository, not a fixture: `adapters/_template` is a package with a
    // built entrypoint like any other, and the underscore is what says it is
    // not a connector.
    expect(discoverAdapterIds()).not.toContain("_template");
    expect(discoverAdapterIds()).not.toContain("template");
  });

  it("ignores an installed package whose name is not a module id", () => {
    // npm would publish `@pontix/adapter-Fixture_1` happily; this project
    // would not load it, because `loadAdapter` holds every id to the same rule.
    // Listing it here is the disagreement: the panel offers a connector, and
    // enabling it reports that its own id is not a module id.
    const scope = join(root, "node_modules", "@pontix");
    // One directory per shape the rule turns away, each on its own so a single
    // mistake cannot hide behind another in the same name.
    const rejected = [
      "adapter-has.dot",
      "adapter-under_score",
      "adapter-1st",
      "adapter-Upper",
      "adapter-upperCase",
      `adapter-${"a".repeat(41)}`,
    ];
    // Forty characters is the limit, not thirty-nine: an id that sits exactly
    // on it has to survive, or the rule is stricter than it says it is.
    const accepted = [`adapter-${"a".repeat(40)}`, "adapter-ok"];
    for (const name of [...rejected, ...accepted]) {
      mkdirSync(join(scope, name), { recursive: true });
    }

    const ids = discoverAdapterIds(deepInside());
    expect(ids).toEqual(["a".repeat(40), "ok"]);
  });

  it("still lists what is installed next to the CLI", () => {
    // The node_modules scan is not replaced by the directory one. Mercadona is a
    // dependency of this package and gcal is found by the directory scan; both
    // must keep being found.
    expect(discoverAdapterIds()).toEqual(expect.arrayContaining(["mercadona", "gcal"]));
  });
});

describe("loading a module", () => {
  it("loads an adapter that exists only in the workspace directory", async () => {
    workspace();
    adapter("fixture", { displayName: "From the checkout" });

    const loaded = await loadAdapter("fixture", deepInside());
    expect(loaded.displayName).toBe("From the checkout");
  });

  it("prefers the installed package when both sources have the id", async () => {
    // The documented rule: an installed copy is one somebody asked for by name
    // and Node resolved through the package's own layout, so the checkout is a
    // fallback and never an override.
    workspace();
    adapter("mercadona", { displayName: "From the checkout" });

    const loaded = await loadAdapter("mercadona", deepInside());
    expect(loaded.displayName).toBe("Mercadona");
  });

  it("does not swap in the checkout when the installed package throws on load", async () => {
    // The installed copy exists and is broken. Falling back would run bytes the
    // operator never installed and hide the fault behind a working connector.
    workspace();
    const { id } = installed("throws", `throw new Error("evaluation blew up");\n`);
    adapter(id, { displayName: "From the checkout" });

    await expect(loadAdapter(id, deepInside())).rejects.toThrow(/evaluation blew up/);
  });

  it("does not swap in the checkout when the installed package imports something missing", async () => {
    // Node reports this as ERR_MODULE_NOT_FOUND too, the same code as an absent
    // package. Only the specifier in the message tells the two apart.
    workspace();
    const bare = installed("bare", `import "conduit-test-no-such-dependency";\nexport default {};\n`);
    const relative = installed("rel", `import "./gone.js";\nexport default {};\n`);
    adapter(bare.id, { displayName: "From the checkout" });
    adapter(relative.id, { displayName: "From the checkout" });

    await expect(loadAdapter(bare.id, deepInside())).rejects.toThrow(
      /conduit-test-no-such-dependency/,
    );
    await expect(loadAdapter(relative.id, deepInside())).rejects.toThrow(/gone\.js/);
  });

  it("does not swap in the checkout when the installed package has no entrypoint", async () => {
    // Present but unusable is not absent: the limitation is that Node words this
    // as a missing module, so the check has to refuse it by what it names.
    workspace();
    const { id, dir } = installed("noentry", "");
    rmSync(join(dir, "index.js"));
    adapter(id, { displayName: "From the checkout" });

    await expect(loadAdapter(id, deepInside())).rejects.not.toThrow(/is not installed/);
  });

  it("uses the checkout when the package is genuinely absent", async () => {
    workspace();
    adapter("absent-with-copy", { displayName: "From the checkout" });

    const loaded = await loadAdapter("absent-with-copy", deepInside());
    expect(loaded.displayName).toBe("From the checkout");
  });

  it("still says how to install a module that is genuinely missing", async () => {
    workspace();
    adapter("unbuilt", { built: false });
    // Absent everywhere, and not even a checkout copy to fall back to.

    await expect(loadAdapter("unbuilt", deepInside())).rejects.toThrow(
      /Adapter "unbuilt" is not installed\. Try: pnpm add @pontix\/adapter-unbuilt/,
    );
  });

  it("refuses an id that would escape the adapters directory", async () => {
    workspace();
    // The traversal target is real and loadable, so only the id rule can be
    // what stops it being loaded.
    adapter("fixture");

    for (const bogus of [
      "../adapters/fixture",
      "../../etc/passwd",
      "..",
      "/etc/passwd",
      "fixture/../fixture",
      "Fixture",
      "",
    ]) {
      await expect(loadAdapter(bogus, deepInside()), bogus).rejects.toThrow(/is not a module id/);
    }
  });
});

describe("locating a module's files", () => {
  it("resolves an adapter that is only a built checkout, not an installed package", () => {
    // The observed failure: `capture gcal --write` loaded the adapter from the
    // checkout, then asked Node for an installed package that was never there.
    workspace();
    adapter("checkout-only");

    const entry = resolveAdapterEntry("checkout-only", deepInside());

    expect(entry).toEqual({
      source: "checkout",
      path: join(root, "adapters", "checkout-only", "dist", "index.js"),
    });
    expect(adapterMappersPath("checkout-only", deepInside())).toBe(
      join(root, "adapters", "checkout-only", "mappers.json"),
    );
  });

  it("resolves an installed package to the installed copy, as loadAdapter does", () => {
    workspace();
    adapter("mercadona");

    const entry = resolveAdapterEntry("mercadona", deepInside());

    expect(entry.source).toBe("installed");
    expect(entry.path).not.toContain(root);
  });

  it("does not fall through to the checkout when the installed package is broken", () => {
    // Same rule as loading: present but unusable is a fault the operator sees,
    // and a mappers path taken from the checkout would edit bytes they did not
    // install.
    workspace();
    const { id, dir } = installed("nomain", "");
    rmSync(join(dir, "index.js"));
    adapter(id);

    expect(() => resolveAdapterEntry(id, deepInside())).toThrow(/Cannot find module/);
    expect(() => adapterMappersPath(id, deepInside())).toThrow(/Cannot find module/);
  });

  it("says how to install a module found nowhere, rather than throwing a raw resolver error", () => {
    workspace();

    expect(() => adapterMappersPath("nowhere", deepInside())).toThrow(
      /Adapter "nowhere" is not installed\. Try: pnpm add @pontix\/adapter-nowhere/,
    );
  });
});

describe("describing an install", () => {
  it("calls a built workspace directory a checkout and reads its version", () => {
    workspace();
    adapter("checkout-only");
    writeFileSync(
      join(root, "adapters", "checkout-only", "package.json"),
      JSON.stringify({ name: "@pontix/adapter-checkout-only", main: "./dist/index.js", version: "1.2.3" }),
    );

    expect(describeInstall("checkout-only", deepInside())).toEqual({
      package: "@pontix/adapter-checkout-only",
      version: "1.2.3",
      install: "checkout",
      installRoot: null,
    });
  });

  it("reports the manifest's description, trimmed and capped, and omits a missing or non-string one", () => {
    workspace();
    const describeWith = (id: string, description: unknown) => {
      adapter(id);
      writeFileSync(
        join(root, "adapters", id, "package.json"),
        JSON.stringify({ name: `@pontix/adapter-${id}`, main: "./dist/index.js", version: "1.0.0", description }),
      );
      return describeInstall(id, deepInside());
    };

    expect(describeWith("desc-ok", "  Weekly shop.  ").description).toBe("Weekly shop.");
    expect(describeWith("desc-long", "x".repeat(400)).description).toHaveLength(300);
    expect(describeWith("desc-num", 7)).not.toHaveProperty("description");
    expect(describeWith("desc-blank", "   ")).not.toHaveProperty("description");
    expect(describeWith("desc-none", undefined)).not.toHaveProperty("description");
  });

  it("reports the manifest's localized descriptions, keeping only well-formed entries", () => {
    workspace();
    const describeWith = (id: string, descriptions: unknown) => {
      adapter(id);
      writeFileSync(
        join(root, "adapters", id, "package.json"),
        JSON.stringify({ name: `@pontix/adapter-${id}`, main: "./dist/index.js", version: "1.0.0", pontix: { descriptions } }),
      );
      return describeInstall(id, deepInside());
    };

    expect(describeWith("loc-ok", { en: "  Weekly shop.  ", "pt-BR": "Compras." }).descriptions).toEqual({
      en: "Weekly shop.",
      "pt-BR": "Compras.",
    });
    expect(describeWith("loc-long", { en: "x".repeat(400) }).descriptions?.["en"]).toHaveLength(300);
    expect(describeWith("loc-mixed", { en: "ok", ES: "bad key", fr: "   ", de: 5 }).descriptions).toEqual({ en: "ok" });
    expect(describeWith("loc-empty", {})).not.toHaveProperty("descriptions");
    expect(describeWith("loc-array", ["en"])).not.toHaveProperty("descriptions");
    expect(describeWith("loc-str", "Weekly shop.")).not.toHaveProperty("descriptions");
    expect(describeWith("loc-none", undefined)).not.toHaveProperty("descriptions");
  });

  it("calls a package under node_modules an npm install", () => {
    const { id, dir } = installed("npm-kind", "export default {};");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: `@pontix/adapter-${id}`, main: "./index.js", version: "0.4.0" }),
    );

    // The fixture's entry is `index.js` in the package root, so the root the
    // registry derives (two levels up from the entry) is `@pontix`, which still
    // sits under node_modules: the kind is what is asserted here.
    expect(describeInstall(id).install).toBe("npm");
  });

  it("calls a node_modules symlink into a workspace a checkout", () => {
    // Inside this repository the installed copy of every connector is such a link.
    expect(describeInstall("mercadona").install).toBe("checkout");
  });

  it("finds the project that holds an npm install", () => {
    expect(installRootOf("/p/app/node_modules/@pontix/adapter-gcal", "gcal")).toBe("/p/app");
    // A global npm install: the root is the prefix's lib directory.
    expect(installRootOf("/usr/local/lib/node_modules/@pontix/adapter-gcal", "gcal")).toBe("/usr/local/lib");
    // A nested copy belongs to the nearest node_modules above it.
    expect(installRootOf("/p/app/node_modules/x/node_modules/@pontix/adapter-gcal", "gcal")).toBe(
      "/p/app/node_modules/x",
    );
  });

  it("finds the project root above pnpm's store, not the store's inner node_modules", () => {
    expect(
      installRootOf("/p/app/node_modules/.pnpm/@pontix+adapter-gcal@1.0.0/node_modules/@pontix/adapter-gcal", "gcal"),
    ).toBe("/p/app");
  });

  it("locates the CLI's own install root, and calls a workspace a checkout", () => {
    expect(describeCliInstall().install).toBe("checkout");
    expect(describeCliInstall().installRoot).toBeNull();

    const dist = join(root, "app", "node_modules", "@pontix", "cli", "dist");
    mkdirSync(dist, { recursive: true });
    const found = describeCliInstall(dist);
    expect(found.install).toBe("npm");
    expect(found.installRoot).toMatch(/app$/);
  });

  it("gives no root for a path that is not a package manager layout", () => {
    expect(installRootOf("/p/app/adapters/gcal", "gcal")).toBeNull();
    expect(installRootOf("/node_modules/@pontix/adapter-gcal", "gcal")).toBeNull();
    expect(installRootOf("/p/app/node_modules/@pontix/adapter-other", "gcal")).toBeNull();
  });

  it("reports a null version rather than failing when the manifest has none", () => {
    workspace();
    adapter("no-version");

    expect(describeInstall("no-version", deepInside()).version).toBeNull();
  });
});
