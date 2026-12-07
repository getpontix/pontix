import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The version of this CLI, read from its own package.json.
 *
 * Relative to this file (`dist/` when built, `src/` under test), so it is the
 * same in a published package, a global install and the Docker image: npm
 * always ships `package.json`, whatever `files` says. It is read at runtime
 * rather than baked in, so a release bump cannot leave the two disagreeing.
 */
export function cliVersion(from = dirname(fileURLToPath(import.meta.url))): string {
  try {
    const manifest = JSON.parse(readFileSync(join(from, "..", "package.json"), "utf8")) as { version?: unknown };
    if (typeof manifest.version === "string") return manifest.version;
  } catch {
    /* Falls through: a missing manifest costs the number, not the command. */
  }
  return "unknown";
}
