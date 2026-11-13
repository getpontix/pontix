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
export const ADAPTER_ID = "gcal";

/**
 * Where each field is read from.
 *
 * Loaded from `mappers.json` rather than written in code, because a fact about
 * somebody else's API can then be corrected without releasing a package. Read
 * from disk rather than imported: JSON module imports are still experimental in
 * Node and warn on every start.
 *
 * The cast is not a validation, on purpose: this file ships inside the package
 * and is as trusted as the code beside it. A definition arriving from anywhere
 * else must be validated before it reaches here.
 *
 * The token response is in here too, like every login response in this
 * repository, so `conduit capture` and the drift report can see it.
 */
export const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;
