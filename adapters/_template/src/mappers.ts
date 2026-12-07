import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MapperSet } from "@pontix/core/adapter";

/**
 * The connector's own name.
 *
 * Here because every `applyMapper` call needs it to attribute a drift report,
 * and this is the one module in the package that imports nothing from it — so
 * everything else can read it without a cycle.
 *
 * EXAMPLE: change it to the directory name under `adapters/`; it prefixes every
 * tool name.
 */
export const ADAPTER_ID = "template";

/**
 * Where each field is read from.
 *
 * Loaded from `mappers.json` rather than written in code, because this is the
 * part that breaks. A fact about somebody else's API can then be corrected
 * without releasing a package; a program cannot.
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
 * **A login response belongs in here too.** It is the payload with the least
 * confirmed field names in any connector — nobody captures a login twice — so
 * reading it with a hand-written `??` chain is the one place a rename would
 * need a release, and the one response `pontix capture` could not observe.
 * See `adapters/wallapop/src/auth.ts` for the worked example.
 */
export const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;
