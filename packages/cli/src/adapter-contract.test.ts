import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_ADAPTER_DEPENDENCIES,
  adapterManifests,
  offendingDependencies,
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
  it("allows a manifest that declares only core", () => {
    expect(offendingDependencies({ dependencies: { "@conduit/core": "workspace:*" } })).toEqual([]);
  });

  it("allows a manifest that declares no dependencies at all", () => {
    expect(offendingDependencies({})).toEqual([]);
    expect(offendingDependencies({ dependencies: {} })).toEqual([]);
  });

  it("names a dependency the contract does not allow", () => {
    // The exact case this feature removed. Without this, the check could pass
    // by never having been able to fail.
    const offenders = offendingDependencies({
      dependencies: { "@conduit/core": "workspace:*", zod: "^3.23.8" },
    });

    expect(offenders).toEqual(["zod"]);
  });

  it("names every offender, sorted, so one fix at a time is not needed", () => {
    const offenders = offendingDependencies({
      dependencies: { undici: "^6", "@conduit/core": "workspace:*", "fast-xml-parser": "^4" },
    });

    expect(offenders).toEqual(["fast-xml-parser", "undici"]);
  });

  it("ignores devDependencies, which never reach the operator's process", () => {
    // An adapter must still be able to have tests and a build.
    const offenders = offendingDependencies({
      dependencies: { "@conduit/core": "workspace:*" },
      devDependencies: { vitest: "^2.1.0", typescript: "^5.6.0" },
    });

    expect(offenders).toEqual([]);
  });

  it("reads anything that is not a dependency map as declaring nothing", () => {
    for (const odd of [null, undefined, "text", 7, [], { dependencies: "zod" }, { dependencies: [] }]) {
      expect(offendingDependencies(odd)).toEqual([]);
    }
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

    expect(directories).toEqual(expect.arrayContaining(["gcal", "mercadona", "playtomic", "wallapop"]));
    expect(manifests.length).toBeGreaterThanOrEqual(5);
  });

  it.each(
    (adaptersDir === undefined ? [] : adapterManifests(adaptersDir)).map(
      (one) => [one.directory, one] as const,
    ),
  )("%s declares nothing beyond the contract", (_directory, one) => {
    const offenders = offendingDependencies(one.manifest);

    expect(
      offenders,
      `${one.path} declares ${offenders.join(", ")}. An adapter may depend only on ` +
        `${ALLOWED_ADAPTER_DEPENDENCIES.join(", ")} — core re-exports what an adapter needs. ` +
        `See packages/cli/src/adapter-contract.ts for why.`,
    ).toEqual([]);
  });
});
