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

export type { PanelAccount, PanelCredential, PanelModule } from "../modules.js";
export type { CatalogEntry, CatalogItem, InstallDescriptor } from "../catalog.js";
export type { ModuleUpdate, UpdatesAnswer } from "../updates.js";
export type { StartupInstallStatus } from "../startup-install.js";
export type { PontixRelease, PontixUpdateAnswer } from "../pontix-updates.js";
export type { FilesAnswer, UploadAnswer } from "../files-api.js";
export type { ConnectionSignal, GuideAnswer } from "../guide.js";
export type { StoredFileEntry } from "@pontix/core";
export type { CallEvent } from "../status.js";
// One definition for both sides of the login-session routes: the server builds
// these and the page reads them.
export type { PublicEvent as LoginEvent } from "../login-sessions.js";

/**
 * The activity endpoint's answer.
 *
 * The server adds `drift` to what it read from the status file: a mapper that
 * stopped matching its service is the failure this project exists to make
 * visible, so it travels named rather than mixed in with every other error.
 */
export interface ActivityReport extends Activity {
  readonly drift: readonly CallEvent[];
  /** The name of each API token a listed call came through, while that token exists. */
  readonly tokenNames?: Readonly<Record<string, string>>;
}

/** Whether a server is serving right now, as the panel can tell. */
export type ServerState = "serving" | "stopped" | "never";

/**
 * The three states worth telling apart.
 *
 * "Never ran" and "ran and stopped" are different situations with different
 * next steps, and the age of the report cannot separate them from "running and
 * idle" — a stdio server writes when it starts and when a tool is called, and
 * nothing in between. The recorded process id can.
 */
export function serverState(activity: ActivityReport): ServerState {
  if (!activity.reported) return "never";
  return activity.running === true ? "serving" : "stopped";
}

/** Which pane is showing. */
export type Section = "modules" | "mcp" | "activity" | "catalog" | "connect" | "files";

/**
 * What `GET /api/connect` answers. Only the available shape carries the token,
 * and only that route ever does.
 */
export type { ConnectAnswer } from "../connect-info.js";
