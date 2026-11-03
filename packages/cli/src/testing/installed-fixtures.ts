import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where this package's installed connectors live.
 *
 * `registry.test.ts` plants stand-ins for an installed adapter here rather than
 * in a temporary directory, because this is the only place Node resolves
 * `@conduit/adapter-<id>` from — resolution of a bare specifier starts at the
 * importing module, not at the directory a test hands the registry.
 */
export const INSTALLED_SCOPE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "node_modules",
  "@conduit",
);

/** What every fixture package is called, and nothing a real connector is. */
export const FIXTURE_PREFIX = "adapter-fixture-";

/** A fixture package on disk, and the only supported way to take it away. */
export interface InstalledFixture {
  /** A module id, valid by the registry's rule and used by nothing else. */
  readonly id: string;
  /** The package directory, for a test that needs to damage it further. */
  readonly dir: string;
  remove(): void;
}

/**
 * Writes a package that stands in for an installed connector.
 *
 * `source` becomes its entrypoint verbatim, so a caller can hand it a module
 * that throws, imports something missing, or exports a working adapter — which
 * is the point: these fixtures exist to be loaded by the real Node resolver,
 * not by a mock that would only agree with itself.
 *
 * The id carries random bytes rather than a counter, because two suites plant
 * fixtures and neither can see the other's numbering. Callers must `remove()`
 * what they plant; `sweepInstalledFixtures` is the net for a run that dies
 * before it can.
 */
export function plantInstalledFixture(suffix: string, source: string): InstalledFixture {
  const id = `fixture-${suffix}-${randomBytes(4).toString("hex")}`;
  const dir = join(INSTALLED_SCOPE, `adapter-${id}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: `@conduit/adapter-${id}`, type: "module", main: "./index.js" }),
  );
  writeFileSync(join(dir, "index.js"), source);
  return { id, dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Removes fixture packages an earlier run left behind.
 *
 * Two of those fixtures are broken on purpose, and a run killed before its
 * cleanup leaves one inside the checkout. Nothing else takes it away: `pnpm
 * install` has no opinion about a directory it did not create. From then on
 * `conduit inspect` discovers it, fails to load it, and reports nothing at all
 * — inspect has no per-id tolerance — so the panel of whoever ran the suite
 * goes blank until somebody deletes the directory by hand.
 *
 * This runs as vitest's `globalSetup`, before any file, rather than from the
 * registry suite's own hooks. The suite that trips over a stale fixture is
 * `inspect.test.ts` or one of the e2e suites, and nothing decides which file
 * vitest reaches first: a sweep that only runs when the registry suite starts
 * cleans up after the failure it was meant to prevent.
 */
export default function sweepInstalledFixtures(): void {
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
}
