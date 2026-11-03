import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    /**
     * Cleared before any file runs, not from the registry suite's own hooks.
     * The suites a stale fixture breaks are the ones that spawn real `conduit`
     * processes, and nothing decides which file vitest reaches first.
     */
    globalSetup: ["./src/testing/installed-fixtures.ts"],

    /**
     * One file at a time, because these suites share a directory.
     *
     * `registry.test.ts` stands in for an installed connector by writing a real
     * package into this package's own `node_modules/@conduit` — the only place
     * Node resolves `@conduit/adapter-<id>` from, so the fixture cannot live in
     * a temporary directory like every other one here does. Two of those
     * fixtures are broken on purpose.
     *
     * While they exist, they are installed connectors as far as the rest of the
     * project is concerned: `inspect.test.ts` and the e2e suites spawn real
     * `conduit inspect` and `conduit serve` processes, which discover whatever
     * is in that directory at that instant. Run in parallel, one suite's
     * fixtures become another suite's failure, on a timing nobody controls.
     *
     * The whole package runs in seconds either way, so the parallelism was
     * never buying much.
     */
    fileParallelism: false,
  },
});
