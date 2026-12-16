import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as adapterApi from "./adapter-api.js";
import * as core from "./index.js";

/**
 * The point of the split, pinned from both sides: what a connector needs is
 * there, and what opens the credential store is not.
 *
 * Only runtime values can be asserted here. `CredentialSource` is a type and
 * erases at compile time, so its exclusion is enforced by the compiler and by
 * nothing importing it, not by a line below.
 */
describe("@pontix/core/adapter", () => {
  const HOST_ONLY = [
    "SecretStore",
    "resolveSecretKey",
    "defaultSecretsPath",
    "sameSecret",
    "resolveCredentials",
    "discoverAccounts",
    "setPrimaryAccount",
    // The rules that govern a connector are not something it may read.
    "parsePermissions",
    "NO_PERMISSIONS",
    "DENY_EVERYTHING",
    "dropAccountGrants",
  ] as const;

  it.each(HOST_ONLY)("does not carry %s", (name) => {
    // The measurement that started this: from an installed @pontix/core, an
    // adapter could open the store that holds every other connector's
    // credentials. The environment being scrubbed does not help, because the
    // store is on disk.
    expect(Object.keys(adapterApi)).not.toContain(name);
  });

  it.each(HOST_ONLY)("leaves %s on the package root, where the host reads it", (name) => {
    // The split must not have taken anything away from the host.
    expect(Object.keys(core)).toContain(name);
  });

  it("carries everything the five adapters actually import", () => {
    // Taken from a sweep of adapters/*/src on 2026-11-13, not from a guess at
    // what a connector might want.
    for (const name of [
      "defineAdapter",
      "defineTool",
      "applyMapper",
      "HttpClient",
      "AuthSession",
      "PontixError",
      "naiveUtcNow",
      "FileTooLargeError",
      "z",
    ]) {
      expect(Object.keys(adapterApi)).toContain(name);
    }
  });

  it("keeps the credential declaration half, which a manifest is built from", () => {
    // `redact` is the only runtime value of that half; the rest are types.
    expect(Object.keys(adapterApi)).toContain("redact");
  });

  it("re-exports the same objects as the root, not copies of them", () => {
    // Two `defineTool`s would be the zod problem again in a different coat.
    expect(adapterApi.defineTool).toBe(core.defineTool);
    expect(adapterApi.PontixError).toBe(core.PontixError);
    expect(adapterApi.z).toBe(core.z);
  });
});

describe("the exports map that makes the subpath reachable", () => {
  const manifest = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
  ) as { exports?: Record<string, { types?: string; default?: string }> };

  it("declares ./adapter with its own types", () => {
    // Without the types condition, NodeNext resolves the import and then fails
    // to find a declaration for it, which reads as a broken package.
    expect(manifest.exports?.["./adapter"]).toEqual({
      types: "./dist/adapter-api.d.ts",
      default: "./dist/adapter-api.js",
    });
  });

  it("still declares the root, which every host package imports", () => {
    expect(manifest.exports?.["."]).toEqual({
      types: "./dist/index.d.ts",
      default: "./dist/index.js",
    });
  });
});
