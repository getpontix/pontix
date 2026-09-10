/**
 * What the browser receives from the panel's own API.
 *
 * These are re-exported from the server modules that produce them rather than
 * restated here, so one shape cannot drift from the other. They are types only:
 * `verbatimModuleSyntax` erases a type-only import entirely, so nothing in this
 * file survives into the browser bundle — which is the point, since the modules
 * behind it read the filesystem.
 */
import type { Activity, CallEvent } from "../status.js";

export type { PanelModule } from "../modules.js";
export type { CatalogEntry } from "../catalog.js";
export type { CallEvent } from "../status.js";

/**
 * The activity endpoint's answer.
 *
 * The server adds `drift` to what it read from the status file: a mapper that
 * stopped matching its service is the failure this project exists to make
 * visible, so it travels named rather than mixed in with every other error.
 */
export interface ActivityReport extends Activity {
  readonly drift: readonly CallEvent[];
}

/** Which pane is showing. */
export type Section = "modules" | "activity" | "catalog";
