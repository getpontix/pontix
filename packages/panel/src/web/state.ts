import type { Locale } from "./i18n.js";
import { STRINGS, type Strings } from "./i18n.js";
import type { ClientId, Platform } from "./client-snippets.js";
import { emptyPane, type McpPane } from "./mcp-types.js";
import { emptyGuide, type GuideState } from "./guide.js";
import { emptyPermissionUi, type PermissionUi } from "./permissions-model.js";
import { emptyTokensPane, type TokensPane } from "./tokens-model.js";
import type { ActivityReport, CatalogItem, ConnectAnswer, FilesAnswer, ModuleUpdate, PanelModule, PontixUpdateAnswer, Section, StartupInstallStatus } from "./contract.js";

/**
 * Everything the rendered panes read.
 *
 * One object passed to each view rather than module-level variables the views
 * close over: a view that takes its state as an argument can be called from a
 * test with a state a test made up, which is the whole reason this code left
 * the page's template literal.
 */
export interface AppState {
  section: Section;
  locale: Locale;
  /** The CSRF value the session handed back. Null before signing in. */
  token: string | null;
  modules: readonly PanelModule[];
  /** Every connector the panel knows of: the live npm list over the bundled one. */
  catalog: readonly CatalogItem[];
  /** Whether the catalogue came from npm or fell back to the bundled file. */
  registry: "live" | "offline";
  /**
   * Ids installed from the catalogue since the page loaded. They are on disk
   * but not loaded: a new adapter needs a restart, so the row says so rather
   * than vanishing or offering Install again.
   */
  installedNow: readonly string[];
  activity: ActivityReport;
  /** Ids the panel has artwork for. */
  icons: readonly string[];
  /** Whether credentials can be written here at all. */
  canStore: boolean;
  /** The config file's name while the panel cannot read it, so changes are refused; null otherwise. */
  configUnreadable: string | null;
  /** Enabled connectors that are not installed (yet), as of the last load. */
  pendingInstalls: readonly StartupInstallStatus[];
  /** Where the browser a sign-in runs in can be watched; null when it opens on the panel's own screen. */
  loginViewUrl: string | null;
  /** Newer versions npm reports, by module id. Empty until (and unless) known. */
  updates: Readonly<Record<string, ModuleUpdate>>;
  /** Whether a newer Pontix was released; null until (and unless) the panel could say. */
  pontix: PontixUpdateAnswer | null;
  /** What the catalogue search box holds. */
  catalogQuery: string;
  /** The category chip that is pressed; null is "All". */
  catalogCategory: string | null;
  /** Ids whose install is running. Kept here because the tile is redrawn while it runs. */
  catalogInstalling: readonly string[];
  /** Why the last install of an id failed, and what the command printed. */
  catalogFailures: Readonly<Record<string, { readonly message: string; readonly output?: string }>>;
  /** Whether the what's-new dialog is open. */
  pontixOpen: boolean;
  /** Whether the panel runs in a container, where an update means a rebuild. */
  container: boolean;
  /** Whether connector updates apply in place (and roll back) here: a container with the module layer on. */
  moduleUpdates: boolean;
  /**
   * Accounts named in the page but with nothing stored yet, by module id. An
   * account exists once one credential is stored for it; until then it is a
   * form here and nothing on the server.
   */
  drafts: Readonly<Record<string, readonly string[]>>;
  /** The module whose primary account is being renamed inline, if any. */
  renaming: string | null;
  /**
   * How to reach the MCP server. Null until the Connect pane is opened, and put
   * back to null when it is left: the token is only held while it is on screen.
   */
  connect: ConnectAnswer | null;
  /** Which client's snippet is showing. */
  client: ClientId;
  /** Which operating system the snippets are written for; starts from the browser's. */
  platform: Platform;
  /** Whether the token is shown in the clear. Always starts masked. */
  revealed: boolean;
  /** What the file area holds. Null until the Files pane is opened, or when it could not be read. */
  files: FilesAnswer | null;
  /** Whether the last read of the file area failed, as opposed to not having happened yet. */
  filesFailed: boolean;
  /** The area the upload form is aimed at; empty until chosen, then the first one offered. */
  filesArea: string;
  /** Whether an upload is running, so the form says so and cannot be sent twice. */
  filesUploading: boolean;
  /** The MCP servers pane: what the panel listed, the form being filled in, the tests and tool pickers open. */
  mcp: McpPane;
  /** The first-run guide: whether it is showing, which step, what was ticked and how the installs went. */
  guide: GuideState;
  /** The account each connector's permission controls are about, and the confirmation open, if any. */
  perm: PermissionUi;
  /** The REST API's tokens in the Connect pane: the list, the form being filled in and, once, a new secret. */
  tokens: TokensPane;
}

/** Before anything has loaded: enough for every view to render honestly. */
export function emptyState(locale: Locale): AppState {
  return {
    section: "modules",
    locale,
    token: null,
    modules: [],
    catalog: [],
    registry: "live",
    installedNow: [],
    activity: { reported: false, events: [], drift: [] },
    icons: [],
    canStore: false,
    configUnreadable: null,
    pendingInstalls: [],
    loginViewUrl: null,
    updates: {},
    pontix: null,
    catalogQuery: "",
    catalogCategory: null,
    catalogInstalling: [],
    catalogFailures: {},
    pontixOpen: false,
    container: false,
    moduleUpdates: false,
    drafts: {},
    renaming: null,
    connect: null,
    client: "claude-code",
    platform: "macos",
    revealed: false,
    files: null,
    filesFailed: false,
    filesArea: "",
    filesUploading: false,
    mcp: emptyPane(),
    guide: emptyGuide(),
    perm: emptyPermissionUi(),
    tokens: emptyTokensPane(),
  };
}

/** The dictionary for whatever language the state is in. */
export function stringsFor(state: AppState): Strings {
  return STRINGS[state.locale];
}
