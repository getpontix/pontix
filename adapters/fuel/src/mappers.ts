import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MapperSet } from "@pontix/core/adapter";

/**
 * The connector's own name, in the one module that imports nothing else from
 * the package, so every other module can read it without a cycle.
 */
export const ADAPTER_ID = "fuel";

/**
 * Where each field is read from, loaded from `mappers.json` rather than written
 * in code: a fact about the Ministry's service can then be corrected without
 * releasing a package.
 *
 * Read from disk rather than imported because JSON module imports are still
 * experimental in Node. The cast is not a validation: this file ships inside
 * the package and is as trusted as the code beside it.
 */
export const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;
