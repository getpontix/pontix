import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ADAPTER_CATEGORIES,
  ADAPTER_DEPENDENCY_EXCEPTIONS,
  ADAPTER_IMPORT_ENTRY,
  ALLOWED_ADAPTER_DEPENDENCIES,
  adapterIdentityProblems,
  isPublishableAdapter,
  releaseRegistrationProblems,
  HOST_IMPORT_ENTRY,
  adapterManifests,
  adapterSourceFiles,
  hostImportLines,
  isIconUrl,
  lacksCorePeer,
  offendingDependencies,
  officialDescriptionProblems,
  pontixMetadataProblems,
  workspaceRoot,
} from "./adapter-contract.js";

/**
 * Two jobs, and they are different.
 *
 * The first describes the rule against manifests written here, including the
 * ones that break it, because a check nobody has seen fail is not known to
 * work. The second runs it over the adapters this checkout really holds, which
 * is what makes the contract true today rather than merely stated.
 */
describe("offendingDependencies", () => {
  it("allows a manifest that declares core as a peer", () => {
    expect(offendingDependencies({ peerDependencies: { "@pontix/core": "workspace:^" } })).toEqual([]);
  });

  it("allows a manifest that declares no dependencies at all", () => {
    expect(offendingDependencies({})).toEqual([]);
    expect(offendingDependencies({ dependencies: {}, peerDependencies: {} })).toEqual([]);
  });

  it("names core when it is a regular dependency", () => {
    // The case this rule exists for: a regular core installs a second copy
    // under version skew, and `instanceof PontixError` fails across the two.
    expect(offendingDependencies({ dependencies: { "@pontix/core": "workspace:^" } })).toEqual([
      "@pontix/core",
    ]);
  });

  it("names a dependency the contract does not allow", () => {
    // Without this, the check could pass by never having been able to fail.
    const offenders = offendingDependencies({
      peerDependencies: { "@pontix/core": "workspace:^" },
      dependencies: { zod: "^3.23.8" },
    });

    expect(offenders).toEqual(["zod"]);
  });

  it("names a peer that is not core", () => {
    const offenders = offendingDependencies({
      peerDependencies: { "@pontix/core": "workspace:^", undici: "^6" },
    });

    expect(offenders).toEqual(["undici"]);
  });

  it("names every offender, sorted, so one fix at a time is not needed", () => {
    const offenders = offendingDependencies({
      dependencies: { undici: "^6", "fast-xml-parser": "^4" },
      peerDependencies: { "@pontix/core": "workspace:^", "left-pad": "^1" },
    });

    expect(offenders).toEqual(["fast-xml-parser", "left-pad", "undici"]);
  });

  it("ignores devDependencies, which never reach the operator's process", () => {
    // An adapter must still be able to have tests and a build, and the build
    // resolves core through a devDependency.
    const offenders = offendingDependencies({
      peerDependencies: { "@pontix/core": "workspace:^" },
      devDependencies: { "@pontix/core": "workspace:^", vitest: "^2.1.0", typescript: "^5.6.0" },
    });

    expect(offenders).toEqual([]);
  });

  it("reads anything that is not a dependency map as declaring nothing", () => {
    for (const odd of [null, undefined, "text", 7, [], { dependencies: "zod" }, { dependencies: [] }]) {
      expect(offendingDependencies(odd)).toEqual([]);
    }
  });
});

describe("the per-adapter dependency exception", () => {
  const peers = { "@pontix/core": "workspace:^" };

  it("names telegram and its protocol libraries, and nothing else", () => {
    expect(ADAPTER_DEPENDENCY_EXCEPTIONS).toEqual({
      telegram: ["@fuman/net", "@fuman/node", "@mtcute/core", "@mtcute/wasm"],
    });
  });

  it("lets telegram depend on its library, pinned exactly", () => {
    const manifest = { peerDependencies: peers, dependencies: { "@mtcute/core": "0.32.8" } };
    expect(offendingDependencies(manifest, "telegram")).toEqual([]);
  });

  it("does not extend to another adapter", () => {
    const manifest = { peerDependencies: peers, dependencies: { "@mtcute/core": "0.32.8" } };
    expect(offendingDependencies(manifest, "wallapop")).toEqual(["@mtcute/core"]);
    expect(offendingDependencies(manifest)).toEqual(["@mtcute/core"]);
  });

  it("reads the exception map by own keys only, so `constructor` finds nothing", () => {
    const manifest = { peerDependencies: peers, dependencies: { "@mtcute/core": "0.32.8" } };
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(offendingDependencies(manifest, id), id).toEqual(["@mtcute/core"]);
    }
  });

  it("refuses a range, a tag or a prefix instead of an exact version", () => {
    for (const version of ["^0.32.8", "~0.32.8", ">=0.32.8", "0.32", "0.x", "latest", "*", "workspace:*", ""]) {
      const manifest = { peerDependencies: peers, dependencies: { "@mtcute/core": version } };
      expect(offendingDependencies(manifest, "telegram"), `version "${version}"`).toEqual(["@mtcute/core"]);
    }
  });

  it("refuses @mtcute/node for telegram: it hard-depends on a native module", () => {
    const manifest = { peerDependencies: peers, dependencies: { "@mtcute/node": "0.32.8" } };
    expect(offendingDependencies(manifest, "telegram")).toEqual(["@mtcute/node"]);
  });

  it("still refuses any other library for telegram", () => {
    const manifest = {
      peerDependencies: peers,
      dependencies: { "@mtcute/core": "0.32.8", undici: "6.0.0" },
    };
    expect(offendingDependencies(manifest, "telegram")).toEqual(["undici"]);
  });
});

describe("lacksCorePeer", () => {
  it("is false when core is a peer", () => {
    expect(lacksCorePeer({ peerDependencies: { "@pontix/core": "workspace:^" } })).toBe(false);
  });

  it("is true when core is missing, or only a regular dependency", () => {
    expect(lacksCorePeer({})).toBe(true);
    expect(lacksCorePeer({ dependencies: { "@pontix/core": "workspace:^" } })).toBe(true);
    expect(lacksCorePeer({ devDependencies: { "@pontix/core": "workspace:^" } })).toBe(true);
  });
});

describe("the adapters in this checkout", () => {
  const root = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
  const adaptersDir = root === undefined ? undefined : join(root, "adapters");

  it("is run from a checkout that actually has adapters", () => {
    // Without this, a scan that found nothing would report a clean contract.
    expect(root).toBeDefined();
    expect(adaptersDir !== undefined && existsSync(adaptersDir)).toBe(true);
  });

  const manifests = adaptersDir === undefined ? [] : adapterManifests(adaptersDir);

  it("includes _template, which is what somebody copies to start", () => {
    // `registry.ts` deliberately skips it, because it is not a connector to
    // serve. Here it matters most: a dependency left in the scaffold becomes a
    // dependency in every connector written from it.
    expect(manifests.map((one) => one.directory)).toContain("_template");
  });

  it("finds every adapter that has a manifest, and at least the ones built here", () => {
    const directories = manifests.map((one) => one.directory);

    expect(directories).toEqual(expect.arrayContaining(["gcal", "mercadona", "wallapop"]));
    expect(manifests.length).toBeGreaterThanOrEqual(4);
  });

  it.each(
    (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).map(
      (one) => [one.directory, one] as const,
    ),
  )("%s declares nothing beyond the contract", (_directory, one) => {
    const offenders = offendingDependencies(one.manifest, one.directory);

    expect(
      offenders,
      `${one.path} declares ${offenders.join(", ")}. An adapter has no \`dependencies\`, and ` +
        `its \`peerDependencies\` hold ${ALLOWED_ADAPTER_DEPENDENCIES.join(", ")} alone — core ` +
        `re-exports what an adapter needs. See packages/cli/src/adapter-contract.ts for why.`,
    ).toEqual([]);
  });

  it.each(
    (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).map(
      (one) => [one.directory, one] as const,
    ),
  )("%s declares core as a peer dependency", (_directory, one) => {
    expect(
      lacksCorePeer(one.manifest),
      `${one.path} must list @pontix/core in peerDependencies, so the host and the adapter share one copy.`,
    ).toBe(false);
  });

  it.each(
    (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).map(
      (one) => [one.directory, one] as const,
    ),
  )("%s has its tile text in English and Spanish", (_directory, one) => {
    expect(
      officialDescriptionProblems(one.manifest),
      `${one.path} needs "pontix": { "descriptions": { "en": "...", "es": "..." } }, one short sentence each, ` +
        `which the panel's catalog shows in the reader's language.`,
    ).toEqual([]);
  });

  it.each(
    (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).map(
      (one) => [one.directory, one] as const,
    ),
  )("%s describes itself for the live catalog", (_directory, one) => {
    expect(
      pontixMetadataProblems(one.manifest),
      `${one.path} needs "pontix": { "displayName": "...", "category": "...", "icon": "https://..." }, ` +
        `which the panel's live catalog and icon fetcher read from the published manifest.`,
    ).toEqual([]);
  });
});

const ICON = "https://example.com/icon.png";
const NAMED = { displayName: "Wallapop", category: "marketplace", icon: ICON };

describe("pontix.descriptions", () => {
  it("is optional, but must be locale-keyed non-empty strings when present", () => {
    expect(pontixMetadataProblems({ pontix: NAMED })).toEqual([]);
    expect(pontixMetadataProblems({ pontix: { ...NAMED, descriptions: { en: "Hi.", "pt-BR": "Oi." } } })).toEqual([]);
    for (const descriptions of ["Hi.", ["Hi."], { EN: "Hi." }, { en: "" }, { en: 3 }, { en: "x".repeat(301) }]) {
      expect(pontixMetadataProblems({ pontix: { ...NAMED, descriptions } }), JSON.stringify(descriptions)).toHaveLength(1);
    }
  });

  it("is required in English and Spanish, as one short sentence, of what ships", () => {
    const ok = { pontix: { ...NAMED, descriptions: { en: "Hi.", es: "Hola." } } };
    expect(officialDescriptionProblems(ok)).toEqual([]);
    expect(officialDescriptionProblems({ pontix: NAMED })).toHaveLength(2);
    expect(officialDescriptionProblems({ pontix: { ...NAMED, descriptions: { en: "Hi." } } })).toHaveLength(1);
    expect(officialDescriptionProblems({ pontix: { ...NAMED, descriptions: { en: "Hi.", es: "x".repeat(121) } } })).toHaveLength(1);
    expect(officialDescriptionProblems(null)).toHaveLength(2);
  });
});

describe("pontixMetadataProblems", () => {
  it("accepts a display name and a category from the vocabulary", () => {
    expect(pontixMetadataProblems({ pontix: { displayName: "Wallapop", category: "marketplace", icon: ICON } })).toEqual([]);
  });

  it("names a missing or misshapen field", () => {
    expect(pontixMetadataProblems({})).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: "Wallapop" })).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: [] })).toHaveLength(1);
    expect(pontixMetadataProblems(null)).toHaveLength(1);
  });

  it("names a bad display name and a bad category separately", () => {
    // Each of these has to be able to fail, or the scan below proves nothing.
    expect(pontixMetadataProblems({ pontix: { displayName: "", category: "sport", icon: ICON } })).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: { displayName: 3, category: "sport", icon: ICON } })).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: { displayName: "x".repeat(61), category: "sport", icon: ICON } })).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: { displayName: "DUIN", category: "gym", icon: ICON } })).toHaveLength(1);
    expect(pontixMetadataProblems({ pontix: { displayName: "", category: "gym", icon: ICON } })).toHaveLength(2);
  });

  it("requires an https icon with a raster extension, never SVG", () => {
    const base = { displayName: "DUIN", category: "sport" };
    expect(pontixMetadataProblems({ pontix: base })).toHaveLength(1);
    for (const icon of [
      "http://example.com/icon.png",
      "https://example.com/icon.svg",
      "https://example.com/icon",
      "https://user:pw@example.com/icon.png",
      "/icon.png",
      7,
    ]) {
      expect(pontixMetadataProblems({ pontix: { ...base, icon } }), String(icon)).toHaveLength(1);
    }
    for (const icon of ["https://example.com/a.PNG", "https://example.com/a.ico?v=2", "https://example.com/a.webp", "https://example.com/a.jpg"]) {
      expect(pontixMetadataProblems({ pontix: { ...base, icon } }), icon).toEqual([]);
    }
    expect(isIconUrl("https://example.com/" + "a".repeat(500) + ".png")).toBe(false);
  });

  it("knows exactly the categories core declares", () => {
    expect([...ADAPTER_CATEGORIES].sort()).toEqual(
      [
        "calendar", "delivery", "developer", "infrastructure", "jobs", "marketplace", "messaging", "other", "productivity", "search",
        "sport", "supermarket", "telco", "transport", "utility",
      ],
    );
  });
});

describe("hostImportLines", () => {
  it("finds a static import of the host entry", () => {
    expect(hostImportLines('import { z } from "@pontix/core";')).toEqual([1]);
    expect(hostImportLines("import { z } from '@pontix/core';")).toEqual([1]);
  });

  it("finds a dynamic import and a require of it", () => {
    // The deliberate reach, which is the one worth seeing in a diff.
    expect(hostImportLines('const core = await import("@pontix/core");')).toEqual([1]);
    expect(hostImportLines('const core = require("@pontix/core");')).toEqual([1]);
  });

  it("does not flag the adapter entry, which is the whole point", () => {
    expect(hostImportLines(`import { z } from "${ADAPTER_IMPORT_ENTRY}";`)).toEqual([]);
    expect(hostImportLines('import { defineTool, z } from "@pontix/core/adapter";')).toEqual([]);
  });

  it("does not flag prose that merely names the package", () => {
    // Failing a connector over a comment teaches people to word their comments
    // around the check instead of respecting it.
    const source = [
      "// `@pontix/core` is the host surface; this file must not reach it.",
      '/** See "@pontix/core" for why. */',
      `import { z } from "${ADAPTER_IMPORT_ENTRY}";`,
    ].join("\n");

    expect(hostImportLines(source)).toEqual([]);
  });

  it("reports every offending line, not only the first", () => {
    const source = [
      'import { z } from "@pontix/core";',
      'import { defineTool } from "@pontix/core/adapter";',
      'const more = await import("@pontix/core");',
    ].join("\n");

    expect(hostImportLines(source)).toEqual([1, 3]);
  });
});

describe("the adapter sources in this checkout", () => {
  const root = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
  const files = root === undefined ? [] : adapterSourceFiles(join(root, "adapters"));

  it("found the adapter sources, tests included", () => {
    // Without this, a scan that found nothing would report a clean contract.
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((one) => one.endsWith(".test.ts"))).toBe(true);
  });

  it(`imports ${ADAPTER_IMPORT_ENTRY}, never ${HOST_IMPORT_ENTRY}`, () => {
    const offenders = files
      .map((path) => ({ path, lines: hostImportLines(readFileSync(path, "utf8")) }))
      .filter((one) => one.lines.length > 0);

    expect(
      offenders.map((one) => `${one.path}:${one.lines.join(",")}`),
      `An adapter must import ${ADAPTER_IMPORT_ENTRY}. ${HOST_IMPORT_ENTRY} carries SecretStore ` +
        `and the key resolution that opens it, so a connector reaching it can read every other ` +
        `connector's credentials. See packages/core/src/adapter-api.ts.`,
    ).toEqual([]);
  });
});

describe("adapterIdentityProblems and releaseRegistrationProblems", () => {
  const manifest = { name: "@pontix/adapter-foo", version: "0.1.0" };
  const config = { packages: { "adapters/foo": { component: "@pontix/adapter-foo" } } };
  const versions = { "adapters/foo": "0.1.0" };

  it("accept an adapter whose names agree and which is registered", () => {
    expect(adapterIdentityProblems("foo", manifest, "foo")).toEqual([]);
    expect(releaseRegistrationProblems("foo", manifest, config, versions)).toEqual([]);
  });

  it("name an id or package name that is not the directory", () => {
    expect(adapterIdentityProblems("foo", manifest, "template")).toHaveLength(1);
    expect(adapterIdentityProblems("foo", { name: "@pontix/adapter-template" }, "foo")).toHaveLength(1);
    expect(adapterIdentityProblems("foo", {}, undefined)).toHaveLength(2);
  });

  it("name a missing config entry, a missing version and a version that differs", () => {
    expect(releaseRegistrationProblems("foo", manifest, { packages: {} }, versions)).toHaveLength(1);
    expect(releaseRegistrationProblems("foo", manifest, config, {})).toHaveLength(1);
    expect(releaseRegistrationProblems("foo", manifest, config, { "adapters/foo": "0.2.0" })).toHaveLength(1);
    expect(releaseRegistrationProblems("foo", manifest, null, null)).toHaveLength(2);
  });

  it("treat _ folders and private packages as not publishable", () => {
    expect(isPublishableAdapter("_template", {})).toBe(false);
    expect(isPublishableAdapter("_parked", {})).toBe(false);
    expect(isPublishableAdapter("foo", { private: true })).toBe(false);
    expect(isPublishableAdapter("foo", manifest)).toBe(true);
  });
});

describe("every publishable adapter in this checkout", () => {
  const root = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
  const adaptersDir = root === undefined ? undefined : join(root, "adapters");
  const publishable = (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).filter((one) =>
    isPublishableAdapter(one.directory, one.manifest),
  );
  const readJson = (file: string): unknown =>
    root === undefined ? undefined : JSON.parse(readFileSync(join(root, file), "utf8"));

  it("found the publishable adapters, and left the scaffold and parked ones out", () => {
    const directories = publishable.map((one) => one.directory);
    expect(directories).toEqual(expect.arrayContaining(["gcal", "mercadona", "wallapop"]));
    expect(directories).not.toContain("_template");
    expect(directories).not.toContain("_parked");
  });

  it.each(publishable.map((one) => [one.directory, one] as const))(
    "%s has an id and a package name that match its directory",
    async (directory, one) => {
      const main = (one.manifest as { main?: string }).main ?? "./dist/index.js";
      const entry = join(dirname(one.path), main);
      expect(existsSync(entry), `${entry} is missing: run \`pnpm build\` before the tests.`).toBe(true);
      const loaded = (await import(pathToFileURL(entry).href)) as { default: { id: unknown } };

      expect(
        adapterIdentityProblems(directory, one.manifest, loaded.default.id),
        `${one.path}: the directory, the package name and the adapter's \`ADAPTER_ID\` must agree ` +
          `(see docs/adapter-guide.md, section 2).`,
      ).toEqual([]);
    },
  );

  it.each(publishable.map((one) => [one.directory, one] as const))(
    "%s is registered with release-please at its own version",
    (directory, one) => {
      expect(
        releaseRegistrationProblems(
          directory,
          one.manifest,
          readJson("release-please-config.json"),
          readJson(".release-please-manifest.json"),
        ),
        `Register adapters/${directory} in release-please-config.json and .release-please-manifest.json ` +
          `(see docs/adapter-guide.md, section 10).`,
      ).toEqual([]);
    },
  );
});
