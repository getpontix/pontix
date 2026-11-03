import { readdirSync, rmSync } from "node:fs";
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
