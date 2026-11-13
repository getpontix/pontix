import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MapperSet } from "@conduit/core/adapter";

/**
 * The connector's own name.
 *
 * Here because every `applyMapper` call needs it to attribute a drift report,
 * and this is the one module in the package that imports nothing from it — so
 * everything else can read it without a cycle.
 */
export const ADAPTER_ID = "playtomic";

/**
 * Where each field is read from.
 *
 * Loaded from `mappers.json` rather than written in code, because this is the
 * part that breaks: a drift report once showed an upstream renaming `results`
 * to `pedidos`. A fact about Playtomic's field names can be corrected without
 * releasing a package; a program cannot.
 *
 * Read from disk rather than imported, for two reasons. JSON module imports are
 * still experimental in Node and warn on every start; and an import is resolved
 * once, so the definitions could never be reloaded — which is the whole point
 * of making them data.
 *
 * The cast is not a validation, on purpose: this file ships inside the package
 * and is as trusted as the code beside it. A definition arriving from anywhere
 * else must be validated before it reaches here.
 *
 * Its own module rather than a corner of `schema.ts`, because the login reads
 * from it too — and the login response is a payload with candidate field names
 * like any other.
 */
export const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;
