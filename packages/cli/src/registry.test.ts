import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { discoverAdapterIds, loadAdapter } from "./registry.js";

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
 * this package's real `node_modules/@conduit`. Each gets a unique id and is
 * removed afterwards, whether or not the test passed.
 */
const INSTALLED_SCOPE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "node_modules",
  "@conduit",
);
/** What every fixture package is called, and nothing a real connector is. */
const FIXTURE_PREFIX = "adapter-fixture-";

const installedDirs: string[] = [];
const installed = (suffix: string, source: string): string => {
  const id = `fixture-${suffix}-${process.pid}-${installedDirs.length}`;
  const dir = join(INSTALLED_SCOPE, `adapter-${id}`);
  mkdirSync(dir, { recursive: true });
  installedDirs.push(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `@conduit/adapter-${id}`, type: "module", main: "./index.js" }),
  );
  writeFileSync(join(dir, "index.js"), source);
  return id;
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
  { name = `@conduit/adapter-${id}`, built = true, displayName = id } = {},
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

/**
 * A run killed between creating a fixture and the cleanup below leaves a
 * deliberately broken package inside this checkout. Nothing else removes it:
 * `pnpm install` has no opinion about a directory it did not create, and from
 * then on `conduit inspect` finds it, fails to load it, and reports nothing at
 * all — so the panel of whoever ran the suite goes blank until someone deletes
 * it by hand. Sweeping first makes that state cost one run instead of a
 * debugging session.
 */
beforeAll(() => {
  let entries: readonly string[];
  try {
    entries = readdirSync(INSTALLED_SCOPE);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith(FIXTURE_PREFIX)) {
      rmSync(join(INSTALLED_SCOPE, entry), { recursive: true, force: true });
    }
  }
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "conduit-registry-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const dir of installedDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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
    adapter("mything", { name: "@conduit/adapter-template" });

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
    // npm would publish `@conduit/adapter-Fixture_1` happily; this project
    // would not load it, because `loadAdapter` holds every id to the same rule.
    // Listing it here is the disagreement: the panel offers a connector, and
    // enabling it reports that its own id is not a module id.
    const scope = join(root, "node_modules", "@conduit");
    for (const name of ["adapter-Fixture_1", "adapter-1st", "adapter-has.dot", "adapter-ok"]) {
      mkdirSync(join(scope, name), { recursive: true });
    }

    const ids = discoverAdapterIds(deepInside());
    expect(ids).toEqual(["ok"]);
  });

  it("still lists what is installed next to the CLI", () => {
    // The node_modules scan is not replaced by the directory one. Both adapters
    // below are dependencies of this package and must keep being found.
    expect(discoverAdapterIds()).toEqual(expect.arrayContaining(["mercadona", "playtomic"]));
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
    const id = installed("throws", `throw new Error("evaluation blew up");\n`);
    adapter(id, { displayName: "From the checkout" });

    await expect(loadAdapter(id, deepInside())).rejects.toThrow(/evaluation blew up/);
  });

  it("does not swap in the checkout when the installed package imports something missing", async () => {
    // Node reports this as ERR_MODULE_NOT_FOUND too, the same code as an absent
    // package. Only the specifier in the message tells the two apart.
    workspace();
    const bare = installed("bare", `import "conduit-test-no-such-dependency";\nexport default {};\n`);
    const relative = installed("rel", `import "./gone.js";\nexport default {};\n`);
    adapter(bare, { displayName: "From the checkout" });
    adapter(relative, { displayName: "From the checkout" });

    await expect(loadAdapter(bare, deepInside())).rejects.toThrow(/conduit-test-no-such-dependency/);
    await expect(loadAdapter(relative, deepInside())).rejects.toThrow(/gone\.js/);
  });

  it("does not swap in the checkout when the installed package has no entrypoint", async () => {
    // Present but unusable is not absent: the limitation is that Node words this
    // as a missing module, so the check has to refuse it by what it names.
    workspace();
    const id = installed("noentry", "");
    rmSync(join(installedDirs.at(-1) ?? "", "index.js"));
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
      /Adapter "unbuilt" is not installed\. Try: pnpm add @conduit\/adapter-unbuilt/,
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
