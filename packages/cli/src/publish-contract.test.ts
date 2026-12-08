import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { workspaceRoot } from "./adapter-contract.js";
import {
  REQUIRED_WORKSPACE_PROTOCOL,
  WORKSPACE_DIRECTORIES,
  caretCanRange,
  offendingWorkspacePins,
  workspaceManifests,
} from "./publish-contract.js";

describe("offendingWorkspacePins", () => {
  it("accepts the protocol that publishes a range", () => {
    expect(offendingWorkspacePins({ dependencies: { "@pontix/core": "workspace:^" } })).toEqual([]);
  });

  it("names a dependency that would publish an exact pin", () => {
    // The case this feature removed. `workspace:*` packs as the bare version.
    expect(offendingWorkspacePins({ dependencies: { "@pontix/core": "workspace:*" } })).toEqual([
      "@pontix/core",
    ]);
  });

  it("names workspace:~ too, which ranges over patches alone", () => {
    expect(offendingWorkspacePins({ dependencies: { "@pontix/core": "workspace:~" } })).toEqual([
      "@pontix/core",
    ]);
  });

  it("judges peerDependencies the same way", () => {
    expect(offendingWorkspacePins({ peerDependencies: { "@pontix/core": "workspace:^" } })).toEqual([]);
    expect(offendingWorkspacePins({ peerDependencies: { "@pontix/core": "workspace:*" } })).toEqual([
      "@pontix/core",
    ]);
  });

  it("ignores a dependency that is not on the workspace protocol", () => {
    // A real registry range is somebody else's package and not this rule's business.
    expect(offendingWorkspacePins({ dependencies: { zod: "^3.23.8", undici: "*" } })).toEqual([]);
  });

  it("ignores devDependencies, which are never published", () => {
    const offenders = offendingWorkspacePins({
      dependencies: { "@pontix/core": "workspace:^" },
      devDependencies: { "@pontix/adapter-mercadona": "workspace:*" },
    });

    expect(offenders).toEqual([]);
  });

  it("reads anything that is not a dependency map as declaring nothing", () => {
    for (const odd of [null, undefined, "text", 7, [], { dependencies: "x" }]) {
      expect(offendingWorkspacePins(odd)).toEqual([]);
    }
  });
});

describe("caretCanRange", () => {
  it("is false for 0.0.x, where the caret pins exactly", () => {
    // The trap: ^0.0.0 resolves to 0.0.0 and nothing else, so the protocol
    // change alone would have published an exact pin anyway.
    expect(caretCanRange("0.0.0")).toBe(false);
    expect(caretCanRange("0.0.7")).toBe(false);
  });

  it("is true once the minor moves, where the caret ranges over patches", () => {
    expect(caretCanRange("0.1.0")).toBe(true);
    expect(caretCanRange("0.2.9")).toBe(true);
  });

  it("is true for any released major", () => {
    expect(caretCanRange("1.0.0")).toBe(true);
    expect(caretCanRange("2.3.4")).toBe(true);
  });

  it("is false for anything that is not a version", () => {
    for (const odd of [undefined, null, 1, "", "latest", "1.2", "v1.2.3"]) {
      expect(caretCanRange(odd)).toBe(false);
    }
  });
});

describe("the manifests in this checkout", () => {
  const root = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
  const manifests = root === undefined ? [] : workspaceManifests(root);

  it("found the root and the packages under it", () => {
    // Without this, a scan that found nothing would report a clean contract.
    expect(root).toBeDefined();
    expect(manifests.map((one) => one.location)).toEqual(
      expect.arrayContaining([".", "packages/core", "packages/cli", "adapters/gcal"]),
    );
  });

  it("tags every published official adapter with the keyword the panel searches for", () => {
    // The panel finds official connectors on npm by `keywords:pontix-adapter`;
    // an adapter published without it would be left out of the live catalog.
    const adapters = manifests.filter(({ manifest }) => {
      const m = manifest as { name?: unknown; private?: unknown };
      return typeof m.name === "string" && m.name.startsWith("@pontix/adapter-") && m.private !== true;
    });
    expect(adapters.length).toBeGreaterThan(0);
    const untagged = adapters
      .filter(({ manifest }) => {
        const keywords = (manifest as { keywords?: unknown }).keywords;
        return !Array.isArray(keywords) || !keywords.includes("pontix-adapter");
      })
      .map(({ location }) => location);
    expect(untagged).toEqual([]);
  });

  it("covers every directory pnpm-workspace.yaml declares", () => {
    // The globs are spelled in publish-contract.ts rather than parsed. This is
    // what stops that copy from drifting away from the real workspace.
    const yaml = readFileSync(join(root ?? ".", "pnpm-workspace.yaml"), "utf8");
    const globs = [...yaml.matchAll(/^\s*-\s*"?([^"\s]+)"?\s*$/gm)].map((match) => match[1] ?? "");

    expect(globs.length).toBeGreaterThan(0);
    for (const glob of globs) {
      expect(glob).toMatch(/\/\*$/);
      expect(WORKSPACE_DIRECTORIES).toContain(glob.replace(/\/\*$/, ""));
    }
  });

  it.each(manifests.map((one) => [one.location, one] as const))(
    "%s publishes a range, not a pin",
    (_location, one) => {
      const offenders = offendingWorkspacePins(one.manifest);

      expect(
        offenders,
        `${one.path} declares ${offenders.join(", ")} on the workspace protocol with a ` +
          `spelling other than ${REQUIRED_WORKSPACE_PROTOCOL}, which publishes an exact ` +
          `version. See packages/cli/src/publish-contract.ts for what that costs.`,
      ).toEqual([]);
    },
  );

  it.each(manifests.map((one) => [one.location, one] as const))(
    "%s has a version a caret can range over",
    (_location, one) => {
      const version = (one.manifest as { version?: unknown }).version;

      expect(
        caretCanRange(version),
        `${one.path} is at ${String(version)}. A caret over 0.0.x allows that version ` +
          `and nothing else, so every dependent would publish an exact pin regardless ` +
          `of the protocol.`,
      ).toBe(true);
    },
  );
});
