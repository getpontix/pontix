import { NO_VERSION_MESSAGE, type VersionChoice } from "./compatible-version.js";
import { createReadStream } from "node:fs";
import { DEFAULT_PANEL_PORT, PRIMARY_RULE_ACCOUNT, ServerUrlError, type ApiTokenStore, accountEnvName, canonicalAccount, isAccountName, planCredentialWrite, reservedAccountName, setPrimaryAccount, type Logger, type McpServerConfig, type SecretStore } from "@pontix/core";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readConnect, type McpConnection } from "./connect-info.js";
import { ApiTokensApi, apiBaseUrl, panelTokenStore, parseApiTokensRoute, tokenFormModules } from "./api-tokens-api.js";
import { PanelAuth, csrfOk, readCookie, type FrontDoor, type Session } from "./auth.js";
import { OwnerDoor, type DoorKind } from "./setup.js";
import { GuideStore, guideAnswer } from "./guide.js";
import type { OwnerAccountStore } from "./owner-account.js";
import {
  ConfigUnreadableError,
  ID,
  bareToolName,
  changePermissions,
  forgetAccountGrants,
  inspectConfig,
  readConfig,
  setConsent,
  toggle,
  writeConfig,
} from "./config.js";
import type { PermissionEdit } from "./permission-edit.js";
import { BackgroundConfirmations } from "./confirming.js";
import { needsConfirmation } from "./confirmations.js";
import { accountArgs, accountSlotOf, checkModule, confirmFieldNames, inspectInstall, listModules, loginModule, type PanelModule, type Sources } from "./modules.js";
import { mergeCatalog, readCatalog, type CatalogItem, type InstallDescriptor } from "./catalog.js";
import { LOGIN_LOCALES, LoginSessions, type LoginSessionLimits } from "./login-sessions.js";
import { Updater, type CommandRunner, type PlannedInstall } from "./updater.js";
import { OFFICIAL_PACKAGE, UpdateChecker, checkUpdates, compareVersions, type ModuleUpdate, type OfficialConnector, type UpdatesAnswer } from "./updates.js";
import { LayerRefusal, type ModuleLayer } from "./module-layer.js";
import type { StartupInstallStatus } from "./startup-install.js";
import { ReleaseChecker, checkPontixUpdate, defaultManifestPath, readInstalledVersions } from "./pontix-updates.js";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { IconFetcher } from "./icon-fetch.js";
import { findIcon, listIcons } from "./icons.js";
import { auditPathFor, mergeHistory, readAuditTail } from "./history.js";
import { drift, humanCheckNeeded, readActivity, type CallEvent } from "./status.js";
import { HumanChecks, type CheckRunner } from "./human-check.js";
import { openSignInPage, type SignInPageOpener } from "./sign-in-page.js";
import { APP_DIR, page } from "./page.js";
import { FAVICON, FAVICON_PATH } from "./brand.js";
import { defaultWebDir, resolveAsset } from "./assets.js";
import { handleFilesApi, parseFilesRoute } from "./files-api.js";
import { finishMcpSignIn, isMcpPending } from "./mcp-oauth.js";
import { McpServersApi, crossSiteRefusal, expectedHosts, parseMcpServersRoute } from "./mcp-servers-api.js";
import type { McpTestDeps, McpTestLimits } from "./mcp-server-test.js";
import { FILES_PATH, downloadHash, isNavigation, parseFilePath, serveStoredFile, type PanelFiles } from "./files-route.js";
import {
  CALLBACK_PATH,
  OAuthDeclarationError,
  OAuthExchangeError,
  PendingAuthorizations,
  authorizationUrl,
  checkEndpoints,
  exchangeCode,
  plainErrorCode,
  redirectUriFor,
  resultPage,
  resolveClientId,
  validateOAuthSpec,
  type BoundAddress,
} from "./oauth.js";

/** How long `GET /api/icons` waits for downloads already under way. */
const ICON_GRACE_MS = 800;

export interface PanelOptions {
  /** The environment passphrase. One of this or `ownerAccount` is required unless `openAccess` is set. */
  readonly passphrase?: string;
  /**
   * Sign in with the owner's stored username and password instead. If both this
   * and `passphrase` are given the passphrase wins and the account is ignored,
   * so an install that sets the variable behaves exactly as it always has.
   */
  readonly ownerAccount?: OwnerAccountStore;
  readonly configPath: string;
  /**
   * Serve with no front door at all.
   *
   * For working on the panel locally, where a login on every rebuild is what
   * makes people disable auth badly. The caller is responsible for refusing
   * this on any address a network can reach — `index.ts` does.
   */
  readonly openAccess?: boolean;
  /**
   * Where stored files are and how long they stay. Without it `/files/...`
   * answers 404, which is right for a panel with nothing to serve.
   */
  readonly files?: PanelFiles;
  /** Where the session signing key lives, so a restart does not sign you out. */
  readonly sessionKeyPath?: string;
  readonly sources: Sources;
  /** The known-connector registry. Defaults to the one shipped with the panel. */
  readonly catalogPath?: string;
  /**
   * Where the source of this running panel can be obtained.
   *
   * AGPL-3.0 section 13: whoever serves a modified version must offer its
   * source to the people using it. Only the operator knows where their version
   * lives, so this is configuration.
   */
  readonly sourceUrl?: string;
  /**
   * Where the compiled browser modules live.
   *
   * Found beside the running code when not given, which is right for a panel
   * started from `dist`. A test points it at a directory it built itself.
   */
  readonly webDir?: string;
  /**
   * The credential store, when this panel is allowed to write one.
   *
   * A panel with this can hold somebody's supermarket password, which is why
   * `resolveAuthMode` refuses to serve it without a front door.
   */
  readonly secrets?: SecretStore;
  /** 127.0.0.1 by default. A container has to bind 0.0.0.0 to be reachable. */
  readonly host?: string;
  readonly port?: number;
  /**
   * Whether the session cookie is marked `Secure`: set when a proxy terminates
   * TLS, so the cookie can demand https. `"auto"` decides per sign-in: Secure
   * when that request's `Origin` header is https, not otherwise (and not when
   * there is no Origin). Only the caller's own cookie depends on it.
   */
  readonly secureCookies?: boolean | "auto";
  /**
   * The npm registry client behind `GET /api/updates`. A test hands in one with
   * a stub `fetch`; `null` turns the check off, and no request is ever made.
   */
  readonly updates?: UpdateChecker | null;
  /**
   * The GitHub releases client behind `GET /api/pontix-update`. Absent: a real
   * one, unless `updates` is `null`, because that one switch
   * (`PONTIX_PANEL_UPDATE_CHECK=off`) means no outbound request at all. A test
   * hands in one with a stub `fetch`.
   */
  readonly releases?: ReleaseChecker | null;
  /** The release manifest this build was made from. Found beside the code when absent. */
  readonly manifestPath?: string;
  /**
   * Downloads each connector's official icon into the icon directory. Absent:
   * a real one, unless `updates` is `null`, because that switch
   * (`PONTIX_PANEL_UPDATE_CHECK=off`) means no outbound requests at all. A test
   * hands in one with a fake `fetch`; `null` turns fetching off.
   */
  readonly iconFetcher?: IconFetcher | null;
  /** How long `GET /api/icons` waits for downloads under way. A test widens it so a slow machine cannot beat the wait. */
  readonly iconGraceMs?: number;
  /** Whether this panel runs in a container. Detected from the filesystem when absent. */
  readonly container?: boolean;
  /**
   * Installs connectors and their updates into the module layer, goes back to the version an update replaced and uninstalls a connector, in a
   * container. Absent or `null`: updates in place are off. `index.ts` builds
   * one (and runs its cleanup once) when the switch allows; a test hands in a fake.
   */
  readonly moduleLayer?: Pick<ModuleLayer, "install" | "rollback" | "uninstall"> | null;
  /**
   * What the start-up installer found wrong with connectors the config enables
   * but nothing holds. `GET /api/modules` reports it, so the page can show each
   * as that connector's problem. `index.ts` builds it in a container.
   */
  readonly startupInstalls?: { status(): readonly StartupInstallStatus[] };
  /**
   * The version of an official connector to install into the layer: the newest
   * that fits the image's core, or why there is none. Absent: the registry's
   * `latest`, as listed. The catalogue labels the button with it and the install
   * route installs it; both read the same cached answer within its window, and
   * when they still differ the install response reports the version installed.
   */
  readonly compatibleVersion?: (id: string) => Promise<VersionChoice>;
  /** Runs the package manager for an update. A test hands in a stub; none ever runs a real one. */
  readonly runner?: CommandRunner;
  /**
   * Where the browser a sign-in runs in can be watched, when it is not on the
   * operator's own screen (the Docker sidecar). The page links to it while a
   * sign-in is running. Absent: the browser opens on the panel's own host.
   */
  readonly loginViewUrl?: string;
  /**
   * `loginViewUrl` with the viewer's login in it. Served only to the signed-in
   * page, which uses it to open the window and never draws it. Absent: the
   * viewer asks for its password.
   */
  readonly loginViewOpenUrl?: string;
  /**
   * How an MCP client reaches the server this panel sits beside (the Docker
   * image). `url` is the address as the operator's machine sees it, which the
   * panel cannot work out for itself behind a port mapping. Absent: the panel
   * runs on its own and the page explains how to start the HTTP server.
   */
  readonly mcp?: McpConnection;
  /**
   * The REST API's tokens. `index.ts` resolves the file the way `pontix serve`
   * does, so both read the same one; absent, `api-tokens.json` beside the config.
   */
  readonly apiTokens?: ApiTokenStore;
  /**
   * The panel's external base URL, from `PONTIX_PANEL_PUBLIC_URL` and already
   * validated. When set it is the origin of the OAuth `redirect_uri`; unset keeps
   * the address the panel bound.
   */
  readonly publicUrl?: string;
  /**
   * `PONTIX_LOGIN_CDP_URL`: the browser a human check is passed in. Absent: the
   * panel answers `not_supported` to a check, because a Chrome started here
   * would be a window nobody is watching.
   */
  readonly cdpUrl?: string;
  /** Runs one human check. A test hands in a fake; absent, the real browser over `cdpUrl`. */
  readonly humanCheckRunner?: CheckRunner;
  /** Opens a connector's sign-in site in the Pontix browser. A test hands in a fake; absent, the real browser over `cdpUrl`. */
  readonly signInPageOpener?: SignInPageOpener;
  /**
   * Where external MCP servers are installed, the directory `pontix serve` uses
   * too. Absent: "test connection" for an MCP server is unavailable.
   */
  readonly mcpServersDir?: string | undefined;
  /** The installer, launcher and client behind "test connection". A test hands in fakes; absent, the real ones. */
  readonly mcpTestDeps?: McpTestDeps | undefined;
  readonly mcpTestLimits?: Partial<McpTestLimits> | undefined;
  /** Where a failed MCP server test and the child's stderr are logged. Absent: this process's stderr. */
  readonly mcpLogger?: Pick<Logger, "warn"> | undefined;
  /**
   * Where the first-run guide's record lives. Default: `first-run-guide.json`
   * beside the config file, in the same state directory as the owner account.
   */
  readonly guideFile?: string;
  /** Limits of the interactive-login sessions. A test shortens them; nothing else sets this. */
  readonly loginSessions?: Partial<LoginSessionLimits>;
}

const COOKIE = "pontix_panel";
const MAX_BODY_BYTES = 4 * 1024;

/**
 * What the browser sign-in needs that no single request can supply.
 *
 * `bound` is filled by `listen()` and read by the handler, because only the
 * `listen` callback knows which port the server really answered on. It stays
 * undefined until then, and both OAuth routes refuse to run without it.
 */
interface OAuthFlow {
  readonly pending: PendingAuthorizations;
  bound: BoundAddress | undefined;
}

export function createPanel(options: PanelOptions): {
  server: Server;
  listen: () => Promise<{ host: string; port: number }>;
  /** Resolves when no background confirmation is running; tests await it instead of sleeping. */
  confirmationsIdle: () => Promise<void>;
  /**
   * The first-run setup code while the panel is waiting for its owner, else
   * undefined. For the start-up block in the log and for nothing else: no route
   * ever returns it.
   */
  setupCode: () => string | undefined;
} {
  const auth = options.openAccess === true ? undefined : buildAuth(options);
  const host = options.host ?? "127.0.0.1";
  const flow: OAuthFlow = { pending: new PendingAuthorizations(), bound: undefined };
  // One browser login per module at a time: each `pontix login` opens a browser
  // on the host, so a double-click, a reload mid-login or a second tab must not
  // spawn a second one. Held here so it is shared across requests.
  const loginsInFlight = new Set<string>();
  const confirming = new BackgroundConfirmations();
  const loginSessions = new LoginSessions(options.loginSessions);
  const humanChecks = new HumanChecks({
    cdpUrl: options.cdpUrl,
    passedFile: join(dirname(options.configPath), "human-checks.json"),
    ...(options.humanCheckRunner === undefined ? {} : { run: options.humanCheckRunner }),
  });
  const updates =
    options.updates === null ? null : (options.updates ?? new UpdateChecker());
  const releases =
    options.releases !== undefined ? options.releases : updates === null ? null : new ReleaseChecker();
  const icons =
    options.iconFetcher !== undefined
      ? options.iconFetcher
      : updates === null
        ? null
        : new IconFetcher({ dir: options.sources.iconDir });
  const container = options.container ?? inContainer();
  // The layer exists only for a container: anywhere else the package manager updates.
  const layer = container ? (options.moduleLayer ?? undefined) : undefined;
  const mcpServers = new McpServersApi({
    configPath: options.configPath,
    secrets: options.secrets,
    statusFile: options.sources.statusFile,
    mcpServersDir: options.mcpServersDir,
    testDeps: options.mcpTestDeps,
    testLimits: options.mcpTestLimits,
    logger: options.mcpLogger,
    // A server may not take the id of a connector, whether it is installed or only listed.
    // When the installed ones cannot be read the answer is "unknown", never "none".
    connectorIds: async () => {
      const inspected = await inspectInstall(readConfig(options.configPath), options.sources, options.secrets).catch(() => null);
      if (inspected === null) return null;
      return new Set([...inspected.modules.map((module) => module.id), ...readCatalog(options.catalogPath).map((entry) => entry.id)]);
    },
  });
  const updater = new Updater({
    checker: updates,
    container,
    ...(options.runner === undefined ? {} : { run: options.runner }),
  });

  const guide = new GuideStore(options.guideFile ?? join(dirname(options.configPath), "first-run-guide.json"));
  const base = apiBaseUrl(options.mcp?.url);
  const apiTokens = new ApiTokensApi({
    store: options.apiTokens ?? panelTokenStore(join(dirname(options.configPath), "api-tokens.json")),
    modules: async () => {
      const config = readConfig(options.configPath);
      try {
        return tokenFormModules(await listModules(config, options.sources, options.secrets), config);
      } catch (error) {
        // The page only says the connectors cannot be listed; why is for whoever runs the panel.
        console.error(`pontix-panel: API tokens: listing modules failed: ${describeError(error)}`);
        throw error;
      }
    },
    baseUrl: base.url,
    baseUrlIsDefault: base.isDefault,
  });

  const server = createServer((request, response) => {
    void handle(request, response, auth, options, flow, loginsInFlight, { updates, releases, icons, container, layer, updater, loginSessions, confirming, humanChecks, mcpServers, guide, apiTokens }).catch((error: unknown) => {
      // panel.json turned unreadable between a route's check and its write:
      // writeConfig refused, so the answer is the same refusal, not a 500.
      if (error instanceof ConfigUnreadableError && !response.headersSent) {
        send(response, 409, { error: "config_unreadable", message: error.message, file: basename(options.configPath) });
        return;
      }
      // Never let an unexpected failure describe itself to the network.
      send(response, 500, { error: "internal_error" });
    });
  });

  // A login must not outlive the panel that started it.
  server.on("close", () => {
    loginSessions.closeAll();
    humanChecks.closeAll();
  });

  return {
    server,
    confirmationsIdle: () => confirming.idle(),
    setupCode: () => (auth instanceof OwnerDoor ? auth.currentCode() : undefined),
    listen: () =>
      new Promise((ready) => {
        server.listen(options.port ?? DEFAULT_PANEL_PORT, host, () => {
          const address = server.address();
          const bound = typeof address === "object" && address !== null
            ? { host: address.address, port: address.port }
            : { host, port: options.port ?? DEFAULT_PANEL_PORT };
          // The redirect URI of a sign-in is derived from this and from nothing
          // a request says. A `Host` header would work too, and would let
          // whoever sends the request decide where a credential flow points.
          flow.bound = bound;
          ready(bound);
        });
      }),
  };
}

/** Small on purpose: three short strings, and nobody has proved the code yet. */
const SETUP_BODY_BYTES = 4096;

function doorOf(auth: FrontDoor | undefined): DoorKind {
  if (auth === undefined) return "open";
  if (auth instanceof OwnerDoor) return auth.settingUp() ? "setup" : "account";
  return auth.kind;
}

/** Whether the browser says the panel was reached over https. A missing or malformed Origin says nothing, so it is no. */
function originIsHttps(request: IncomingMessage): boolean {
  try {
    return new URL(request.headers.origin ?? "").protocol === "https:";
  } catch {
    return false;
  }
}

/** The cookie and the answer of a successful sign-in, shared by login and setup. */
function startSession(request: IncomingMessage, response: ServerResponse, session: Session, options: PanelOptions): void {
  const attributes = [
    `${COOKIE}=${session.cookie}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${Math.floor((session.expiresAt - Date.now()) / 1000)}`,
  ];
  if (options.secureCookies === true || (options.secureCookies === "auto" && originIsHttps(request))) attributes.push("Secure");
  response.setHeader("set-cookie", attributes.join("; "));
  // Handed back so the client can echo it as a header, which is what makes a
  // cross-site form post unable to change anything.
  send(response, 200, { signedIn: true, token: session.cookie });
}

function buildAuth(options: PanelOptions): FrontDoor {
  if (options.passphrase !== undefined && options.passphrase.trim() !== "") {
    return new PanelAuth(options.passphrase, options.sessionKeyPath);
  }
  if (options.ownerAccount !== undefined) return new OwnerDoor(options.ownerAccount, options.sessionKeyPath, options.mcpLogger);
  throw new Error("A panel with a front door needs a passphrase or an owner account.");
}

/**
 * Starts the confirmation of a connector's field names against this person's
 * account, without waiting for it, and says so: `confirming: true` in the answer,
 * and the modules list keeps saying it until the run ends. Only a connector
 * whose names can be guesses is asked, and only once something has just worked.
 */
async function confirmationFor(
  options: PanelOptions,
  confirming: BackgroundConfirmations,
  id: string,
  account: string | undefined,
): Promise<{ confirming?: true }> {
  if (options.sources.confirmationsFile === undefined) return {};
  try {
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined || !needsConfirmation(module)) return {};
    const slot = accountSlotOf(options.sources, options.secrets, id, account);
    confirming.start(
      `${id}@${slot ?? ""}`,
      () => confirmFieldNames(id, options.sources, account, options.secrets),
      // Never an unhandled rejection: a capture that blew up leaves the stored
      // answer as it was, and the log is where somebody looks for why.
      (error) => console.error(`pontix-panel: confirming ${id}: ${error instanceof Error ? error.message : String(error)}`),
    );
    return { confirming: true };
  } catch {
    return {};
  }
}

/** The modules list as the page sees it: which connectors have a confirmation running. */
function marked(
  modules: PanelModule[],
  confirming: BackgroundConfirmations,
  humanChecks: HumanChecks,
  events: readonly CallEvent[],
): PanelModule[] {
  return modules.map((module) => {
    const withConfirming = confirming.isRunning(module.id) ? { ...module, confirming: true as const } : module;
    // Only a connector that declares a check can be asked to pass one.
    return module.humanCheck !== undefined && humanCheckNeeded(events, module.id, humanChecks.passedAt(module.id))
      ? { ...withConfirming, humanCheckNeeded: true as const }
      : withConfirming;
  });
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  auth: FrontDoor | undefined,
  options: PanelOptions,
  flow: OAuthFlow,
  loginsInFlight: Set<string>,
  registry: {
    readonly updates: UpdateChecker | null;
    readonly releases: ReleaseChecker | null;
    readonly icons: IconFetcher | null;
    readonly container: boolean;
    readonly layer: Pick<ModuleLayer, "install" | "rollback" | "uninstall"> | undefined;
    readonly updater: Updater;
    readonly loginSessions: LoginSessions;
    readonly confirming: BackgroundConfirmations;
    readonly humanChecks: HumanChecks;
    readonly mcpServers: McpServersApi;
    readonly guide: GuideStore;
    readonly apiTokens: ApiTokensApi;
  },
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://panel.invalid");
  const cookie = readCookie(request.headers.cookie, COOKIE);
  const signedIn = auth === undefined || auth.accepts(cookie);

  // Nothing from outside, nothing framed: the panel holds the keys to someone's
  // accounts and has no reason to load a single remote byte. `connect-src` has
  // to be spelled out — without it the directive falls back to `default-src`,
  // which silently blocks the page's own fetch calls and makes the sign-in
  // button do nothing at all. Pinned by a test, because that failure is quiet.
  response.setHeader(
    "content-security-policy",
    "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; " +
      "script-src 'self'; form-action 'none'; frame-ancestors 'none'",
  );
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
  // Never reuse a response from this panel.
  //
  // The page is generated by the running server, so a cached copy is a copy of
  // an older build: every fix ships invisibly and the panel appears broken in
  // ways the code no longer contains. That happened — a cached page from before
  // `connect-src 'self'` existed left the sign-in button doing nothing, with no
  // error, against a server that was already fixed. The state here is small and
  // local, so there is nothing caching would buy.
  response.setHeader("cache-control", "no-store, must-revalidate");

  if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    // A HEAD asks for the headers only, and answering it with a body is what
    // makes a proxy or a health check hang.
    response.end(request.method === "HEAD" ? undefined : page(options.sourceUrl));
    return;
  }

  // The tab icon. Served from this origin because `img-src 'self'` would block
  // the same drawing as a data: URI, and it is public: a browser asks for it
  // before anyone has signed in.
  if ((request.method === "GET" || request.method === "HEAD") && url.pathname === FAVICON_PATH) {
    response.writeHead(200, { "content-type": "image/svg+xml" });
    response.end(request.method === "HEAD" ? undefined : FAVICON);
    return;
  }

  // The page's own code, as files. Served from this origin so the policy above
  // can say `script-src 'self'` — an inline script needs `'unsafe-inline'`,
  // which is the one directive that makes the rest of a policy decorative.
  if (request.method === "GET" && url.pathname.startsWith(APP_DIR)) {
    const file = resolveAsset(options.webDir ?? defaultWebDir(), url.pathname.slice(APP_DIR.length));
    if (file === undefined) {
      send(response, 404, { error: "no_asset" });
      return;
    }
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    createReadStream(file).pipe(response);
    return;
  }

  const wantsIcon = /^\/icons\/([a-z][a-z0-9-]{0,39})$/.exec(url.pathname);
  if (request.method === "GET" && wantsIcon !== null) {
    const icon = findIcon(options.sources.iconDir, wantsIcon[1] as string);
    if (icon === undefined) {
      send(response, 404, { error: "no_icon" });
      return;
    }
    response.writeHead(200, { "content-type": icon.contentType });
    createReadStream(icon.path).pipe(response);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/session") {
    // The CSRF value comes back with it, and that is not a leak: it is the
    // cookie the caller already holds, and returning it is the whole
    // double-submit pattern — another origin can neither set the header nor
    // read this response.
    //
    // Without it a session that outlived the page could not be used. The page
    // learns the value at sign-in, so a reload that restored a session from
    // the cookie had it as null, sent an empty header, and every write came
    // back 403 with no way to recover. Sessions surviving a restart is what
    // made that reachable.
    send(response, 200, {
      signedIn,
      // Which screen to draw. Never the username, and never why an account file
      // is unusable: that is for the log.
      door: doorOf(auth),
      ...(signedIn && cookie !== undefined ? { token: cookie } : {}),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/login") {
    if (auth === undefined) {
      send(response, 200, { signedIn: true });
      return;
    }
    const body = await readJson(request);
    const session = await auth.signIn(body ?? undefined);
    if (session === undefined) {
      // One generic answer per kind of door, whatever was wrong with the body.
      send(response, 401, { error: auth.kind === "account" ? "wrong_credentials" : "wrong_passphrase" });
      return;
    }
    startSession(request, response, session, options);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/setup") {
    // No session exists yet, so the guard the MCP routes use stands in for the
    // CSRF check: a JSON body, this panel's own Origin and an expected Host.
    const refusal = crossSiteRefusal(request, expectedHosts(options.publicUrl, flow.bound));
    if (refusal !== undefined) {
      send(response, refusal.status, { error: refusal.error, message: refusal.message });
      return;
    }
    if (!(auth instanceof OwnerDoor)) {
      send(response, 409, { error: "setup_not_available" });
      return;
    }
    const result = await auth.claim(await readJson(request, SETUP_BODY_BYTES));
    if (result.kind === "ok") {
      // Before the answer, so a reload right after setup already finds it. A
      // failed write is ignored on purpose: the account exists, and the worst
      // outcome is a panel that does not show the guide.
      registry.guide.markPending();
      startSession(request, response, result.session, options);
    } else if (result.kind === "wrong_code") {
      send(response, 401, { error: "wrong_setup_code" });
    } else if (result.kind === "invalid") {
      send(response, 400, { error: result.error });
    } else {
      send(response, 409, { error: "already_set_up" });
    }
    return;
  }

  // Before the session gate, on purpose, and the reason is not obvious: the
  // session cookie is `SameSite=Strict`, and the provider's redirect back is a
  // cross-site navigation, so the browser does not send it. Behind the gate
  // this route would reject every real sign-in. Its protection is `state`
  // instead — see `PendingAuthorizations`.
  if (request.method === "GET" && url.pathname === CALLBACK_PATH) {
    // Not for a panel still waiting for its owner: nothing can be in flight.
    if (auth instanceof OwnerDoor && auth.settingUp()) {
      send(response, 401, { error: "sign_in_required" });
      return;
    }
    await finishSignIn(url, response, options, flow, registry.confirming);
    return;
  }

  const wantsFile = request.method === "GET" || request.method === "HEAD" ? parseFilePath(url.pathname) : undefined;

  if (!signedIn) {
    // A link opened from a chat client is a cross-site navigation, so the
    // `SameSite=Strict` cookie is withheld even from someone signed in. Send the
    // browser to the panel's own page, which holds the session and fetches the
    // file itself. Anything that is not a navigation gets the plain refusal.
    // Only a connector's file has such a link; an upload is never shared
    // outside the panel, so it gets the plain refusal like any other route.
    if (wantsFile !== undefined && wantsFile.kind === "stored" && isNavigation(request)) {
      response.writeHead(302, { location: downloadHash(wantsFile.area, wantsFile.ref) });
      response.end();
      return;
    }
    send(response, 401, { error: "sign_in_required" });
    return;
  }

  if (wantsFile !== undefined) {
    serveStoredFile(request, response, options.files, wantsFile);
    return;
  }
  // A malformed `/files/...` is a miss like any other, not a route that exists.
  if (FILES_PATH.test(url.pathname)) {
    send(response, 404, { error: "no_file" });
    return;
  }

  // The file area: list, upload for a connector, delete. A write needs the CSRF
  // header like every other write; the upload streams its body to disk.
  const filesRoute = parseFilesRoute(request.method, url.pathname);
  if (filesRoute !== undefined) {
    if (options.files === undefined) {
      send(response, 501, { error: "no_file_store" });
      return;
    }
    await handleFilesApi(filesRoute, {
      request,
      response,
      files: options.files,
      csrfPassed: auth === undefined || csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined),
      uploadAreas: async () => {
        const installed = await listModules(readConfig(options.configPath), options.sources, options.secrets);
        return new Set(installed.flatMap((module) => module.accounts.map((account) => (account.primary ? module.id : `${module.id}@${account.name}`))));
      },
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/logout") {
    response.setHeader("set-cookie", `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    send(response, 200, { signedIn: false });
    return;
  }

  // The first-run guide: whether it is waiting, and the one write that ends it.
  if (request.method === "GET" && url.pathname === "/api/guide") {
    send(response, 200, guideAnswer(registry.guide.read(), readActivity(options.sources.statusFile)));
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/guide/finish") {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    // Idempotent, and a no-op for an install that never had a guide: it only
    // ever writes "finished", which is what that install would read as anyway.
    if (registry.guide.read() === "pending" && !registry.guide.finish()) {
      send(response, 500, { error: "guide_not_saved" });
      return;
    }
    send(response, 200, { pending: false });
    return;
  }

  // External MCP servers: its own section, after the session gate like every route here.
  const mcpRoute = parseMcpServersRoute(request.method, url.pathname);
  if (mcpRoute !== undefined) {
    await registry.mcpServers.handle(mcpRoute, {
      request,
      response,
      csrfPassed: auth === undefined || csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined),
      readBody: (limit) => readJson(request, limit),
      allowedHosts: expectedHosts(options.publicUrl, flow.bound),
      signIn: {
        pending: flow.pending,
        redirectUri: flow.bound === undefined ? undefined : redirectUriFor(flow.bound, options.publicUrl),
      },
    });
    return;
  }

  // The REST API's tokens: after the session gate like every route here; a
  // change also needs the CSRF header, and the secret leaves only in the create answer.
  const tokensRoute = parseApiTokensRoute(request.method, url.pathname);
  if (tokensRoute !== undefined) {
    await registry.apiTokens.handle(tokensRoute, {
      request,
      response,
      csrfPassed: auth === undefined || csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined),
      readBody: (limit) => readJson(request, limit),
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/modules") {
    const config = readConfig(options.configPath);
    const listed = await listModules(config, options.sources, options.secrets);
    // Fire and forget: the page shows lettering until the file exists.
    for (const module of listed) registry.icons?.ensure(module.id, module.icon, module.browserOrigins);
    const pendingInstalls = options.startupInstalls?.status() ?? [];
    send(response, 200, {
      modules: marked(listed, registry.confirming, registry.humanChecks, readActivity(options.sources.statusFile).events),
      // The file name only, never its contents: the page tells the operator what
      // to fix, and changes made while it is unreadable are refused.
      ...(inspectConfig(options.configPath).state === "unreadable"
        ? { configUnreadable: basename(options.configPath) }
        : {}),
      // Whether this panel can write them, so the page offers a form only when
      // there is somewhere to put what gets typed into it.
      canStore: options.secrets !== undefined,
      // Enabled connectors that are not installed (yet): each one's own problem, never a list-wide failure.
      ...(pendingInstalls.length === 0 ? {} : { pendingInstalls }),
      ...(options.loginViewUrl === undefined ? {} : { loginViewUrl: options.loginViewUrl }),
      // Behind the same sign-in check as the rest of this answer.
      ...(options.loginViewOpenUrl === undefined ? {} : { loginViewOpenUrl: options.loginViewOpenUrl }),
    });
    return;
  }

  // Separate from the module list on purpose: it is the one answer that leaves
  // the machine, so it can take its full timeout without holding the list (and
  // the page's first paint) hostage. The page asks after it has drawn.
  if (request.method === "GET" && url.pathname === "/api/updates") {
    const config = readConfig(options.configPath);
    const modules = await listModules(config, options.sources, options.secrets);
    const found = registry.updates === null ? {} : await checkUpdates(modules, registry.updates);
    // What the Update button will run, so the page can say so before it is
    // pressed. Planned here because only the server knows the package manager.
    const updates: Record<string, ModuleUpdate> = {};
    for (const [id, update] of Object.entries(found)) {
      const module = modules.find((candidate) => candidate.id === id);
      if (update.updateAvailable && registry.layer !== undefined && module !== undefined && layerInstallable(module)) {
        updates[id] = { ...update, layer: true };
        continue;
      }
      if (!update.updateAvailable || module?.install !== "npm") {
        updates[id] = update;
        continue;
      }
      const planned = await registry.updater.plan(module);
      updates[id] = planned.ok
        ? { ...update, command: planned.plan.display }
        : planned.error === "yarn_unsupported" || planned.error === "install_root_unknown"
          ? { ...update, manual: planned.message }
          : update;
    }
    const answer: UpdatesAnswer = {
      enabled: registry.updates !== null,
      container: registry.container,
      moduleUpdates: registry.layer !== undefined,
      updates,
    };
    send(response, 200, answer);
    return;
  }

  // Whether Pontix itself has a newer release. Same rules as the route above:
  // behind the session, off with the one switch, "unknown" on any failure.
  if (request.method === "GET" && url.pathname === "/api/pontix-update") {
    send(
      response,
      200,
      await checkPontixUpdate({
        checker: registry.releases,
        installed: registry.releases === null ? null : readInstalledVersions(options.manifestPath ?? defaultManifestPath()),
        container: registry.container,
      }),
    );
    return;
  }

  // The one route that returns the MCP token. It sits behind the session like
  // every read here, is never cached, and nothing else (module list, logs, the
  // page) carries the value: the panel reads the file only when asked.
  if (request.method === "GET" && url.pathname === "/api/connect") {
    send(response, 200, readConnect(options.mcp));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/catalog") {
    const live = registry.updates === null ? null : await registry.updates.listOfficial();
    // `inspect` is a subprocess that can fail or hang; before installs existed
    // this route only read a file, so it must still answer without it. With no
    // inspection nothing is known to be installed and no button is offered.
    const inspected = await inspectInstall(readConfig(options.configPath), options.sources, options.secrets).catch(
      () => null,
    );
    const installedIds = new Set((inspected?.modules ?? []).map((module) => module.id));
    // An installed connector's own manifest speaks first, then the registry's
    // `latest` for the ones that are only listed. Never awaited.
    for (const module of inspected?.modules ?? []) registry.icons?.ensure(module.id, module.icon, module.browserOrigins);
    for (const connector of live ?? []) registry.icons?.ensure(connector.id, connector.icon, connector.browserOrigins);
    const merged = mergeCatalog(readCatalog(options.catalogPath), live, installedIds);
    const offered = (item: CatalogItem) => !item.installed && item.status === "installable" && item.package !== undefined;
    // One decision about the install root for the whole page, not one per entry.
    const versioned = merged.filter((item) => offered(item) && item.version !== undefined);
    const plans =
      registry.container || inspected === null
        ? []
        : await registry.updater.planInstalls(
            versioned.map((item) => ({ package: item.package as string, version: item.version as string })),
            inspected.cli,
          );
    const planOf = new Map(versioned.map((item, index) => [item.id, plans[index]]));
    // One choice per offered connector, used for the label and by the install.
    const fits = new Map<string, VersionChoice>();
    if (registry.container && registry.layer !== undefined && options.compatibleVersion !== undefined) {
      await Promise.all(
        merged
          .filter((item) => offered(item) && item.version !== undefined)
          .map(async (item) => fits.set(item.id, await (options.compatibleVersion as NonNullable<typeof options.compatibleVersion>)(item.id))),
      );
    }
    const connectors: CatalogItem[] = merged.map((item) => {
      if (!offered(item)) return item;
      const target = `${item.package}${item.version === undefined ? "" : `@${item.version}`}`;
      let install: InstallDescriptor;
      if (registry.container && registry.layer !== undefined && item.version !== undefined) {
        // The module layer can add it: the same verified install an update gets.
        const fit = fits.get(item.id);
        install =
          fit === undefined
            ? { kind: "layer", package: item.package as string, version: item.version }
            : fit.ok
              ? { kind: "layer", package: item.package as string, version: fit.version }
              : { kind: "unfit", reason: fit.reason };
      } else if (registry.container) {
        // The image carries no connector, so with the layer off or no version to
        // install there is nothing the operator can type: say what to change.
        install =
          registry.layer === undefined
            ? {
                kind: "manual",
                reason: "module_updates_off",
                message: "Installing in place is off in this container (PONTIX_PANEL_MODULE_UPDATES=false). Turn it on to install connectors.",
              }
            : registry.updates === null
              ? {
                  kind: "manual",
                  reason: "registry_off",
                  message: "Registry requests are off in this container (PONTIX_PANEL_UPDATE_CHECK=off). Turn them on to install connectors.",
                }
              : { kind: "manual", reason: "registry_unavailable", message: "The registry could not be reached, so no version can be installed right now. Try again later." };
      } else if (item.version === undefined) {
        // Bundled only: the registry could not vouch for a version, so the
        // panel will not run anything and the operator keeps the old command.
        install = { kind: "manual", reason: "registry_unavailable", command: `pnpm add ${item.package}` };
      } else if (inspected === null) {
        install = { kind: "manual", reason: "inspect_unavailable", command: `pnpm add ${target}` };
      } else {
        const planned = planOf.get(item.id) as PlannedInstall;
        install = planned.ok
          ? { kind: "button", command: planned.plan.display }
          : {
              kind: "manual",
              reason: planned.error,
              message: planned.message,
              ...(planned.command === undefined ? {} : { command: planned.command }),
            };
      }
      return { ...item, install };
    });
    send(response, 200, { connectors, registry: live === null ? "offline" : "live", container: registry.container });
    return;
  }

  const installing = /^\/api\/catalog\/([a-z][a-z0-9-]{0,39})\/install$/.exec(url.pathname);
  if (request.method === "POST" && installing !== null) {
    // Runs a package manager on this host, so a cross-site post must not reach it.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    // Only the id is read from the request. It must name an entry of the live
    // official list: package, version and directory are all derived from that.
    const id = installing[1] as string;
    const live = registry.updates === null ? null : await registry.updates.listOfficial();
    if (live === null) {
      send(response, 503, { error: "registry_unavailable", message: "The npm registry could not be reached, so nothing was installed." });
      return;
    }
    const connector = live.find((candidate) => candidate.id === id);
    if (connector === undefined) {
      send(response, 404, { error: "unknown_connector" });
      return;
    }
    const { modules, cli } = await inspectInstall(readConfig(options.configPath), options.sources, options.secrets);
    if (modules.some((module) => module.id === id)) {
      send(response, 409, { error: "already_installed", message: "This connector is already installed." });
      return;
    }
    if (registry.layer !== undefined) {
      const choice: VersionChoice =
        options.compatibleVersion === undefined ? { ok: true, version: connector.version } : await options.compatibleVersion(id);
      if (!choice.ok) {
        const status = choice.reason === "no_compatible_version" ? 409 : choice.reason === "registry_unavailable" ? 502 : 500;
        send(response, status, { error: choice.reason, message: NO_VERSION_MESSAGE[choice.reason] });
        return;
      }
      await installIntoLayer(response, options, registry.layer, { ...connector, version: choice.version });
      return;
    }
    const planned = await registry.updater.planInstall(connector, cli);
    if (!planned.ok) {
      send(response, 409, {
        error: planned.error,
        message: planned.message,
        ...(planned.command === undefined ? {} : { command: planned.command }),
      });
      return;
    }
    const outcome = await registry.updater.applyInstall(id, planned);
    if (!outcome.ok) {
      if (outcome.status === 502) console.error(`pontix-panel: install ${id} ${planned.version}: failed`);
      send(response, outcome.status, {
        error: outcome.error,
        message: outcome.message,
        ...(outcome.output === undefined ? {} : { output: outcome.output }),
      });
      return;
    }
    console.error(`pontix-panel: install ${id} ${outcome.version}: ok`);
    registry.updater.forget(connector.package);
    // The package is already on disk: a failing refresh must not turn that into
    // an error, or the retry would meet 409 already_installed.
    const refreshed = await listModules(readConfig(options.configPath), options.sources, options.secrets).catch(
      () => null,
    );
    send(response, 200, {
      ok: true,
      id,
      version: outcome.version,
      // `pontix serve` discovered its adapters at start; only a restart loads a new one.
      restartRequired: true,
      ...(refreshed === null ? { modulesStale: true } : { modules: refreshed }),
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/icons") {
    const config = readConfig(options.configPath);
    const installed = (await listModules(config, options.sources, options.secrets)).map((module) => module.id);
    // The downloads were started by the module and catalog answers the page
    // asked for a moment ago. Give them a short, bounded chance to land so the
    // first load can show them; a slow network costs this wait and no more.
    await registry.icons?.settled(options.iconGraceMs ?? ICON_GRACE_MS);
    // Catalog entries have no module yet, so their ids are asked for by name.
    const asked = (url.searchParams.get("ids") ?? "").split(",").filter((id) => id !== "");
    send(response, 200, { ids: listIcons(options.sources.iconDir, [...installed, ...asked]) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/activity") {
    const activity = readActivity(options.sources.statusFile);
    // Drift is read from this run only: an `upstream_changed` from before a fix
    // must not raise the alert again. History is for the table.
    const history = mergeHistory(activity.events, readAuditTail(auditPathFor(options.sources.statusFile)));
    // The name of each API token a call names, while the token exists: the
    // table shows "home automation", not a hex id. A revoked one is shown by id.
    const tokenNames = Object.fromEntries(
      registry.apiTokens.namesOf(history.flatMap((event) => (event.tokenId === undefined ? [] : [event.tokenId]))),
    );
    send(response, 200, { ...activity, events: history, drift: drift(activity.events), ...(Object.keys(tokenNames).length === 0 ? {} : { tokenNames }) });
    return;
  }

  const saving = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/credentials$/.exec(url.pathname);
  if (request.method === "POST" && saving !== null) {
    if (options.secrets === undefined) {
      send(response, 501, { error: "no_credential_store" });
      return;
    }
    if (!csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }

    const id = saving[1] as string;
    const body = await readJson(request);
    const values = body?.["values"];
    if (typeof values !== "object" || values === null) {
      send(response, 400, { error: "no_values" });
      return;
    }
    // Which account the values are for; omitted means the primary one. Storing
    // for a name that has nothing yet is how an account comes to exist.
    const asked = askedAccount(body);
    if (asked === null) {
      send(response, 400, { error: "bad_account" });
      return;
    }
    const slot = accountSlotOf(options.sources, options.secrets, id, asked);

    // Only fields this module declared. A caller must not be able to write a
    // key the connector never asked for, nor one belonging to another.
    const fields =
      (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
        (module) => module.id === id,
      )?.credentials ?? [];
    const declared = new Set(fields.map((field) => field.name));

    // An empty box means forget it, not store an empty password.
    const incoming: Record<string, string> = {};
    for (const [field, value] of Object.entries(values as Record<string, unknown>)) {
      if (declared.has(field) && typeof value === "string") incoming[field] = value;
    }

    // One locked write that also decides what a changed server address takes
    // with it: the token saved for the old address must not be sent to the new
    // one, and must not be there for another process to read in between.
    // Names only, of what the write took away that the request did not send.
    const discarded: string[] = [];
    try {
      options.secrets.update(id, slot, (read) => {
        const plan = planCredentialWrite(
          {
            fields: fields.map((field) => ({
              name: field.name,
              env: field.env,
              description: "",
              secret: field.secret,
              required: field.required,
              ...(field.setBy === undefined ? {} : { setBy: field.setBy }),
              ...(field.kind === undefined ? {} : { kind: field.kind }),
            })),
          },
          incoming,
          read,
        );
        for (const field of plan.forget) if (!Object.hasOwn(incoming, field) && read(field) !== undefined) discarded.push(field);
        return plan;
      });
    } catch (error) {
      if (error instanceof ServerUrlError) {
        // The code is what the page translates; the address is never echoed.
        send(response, 400, { error: "invalid_server_url", reason: error.code, message: error.message });
        return;
      }
      throw error;
    }
    const written = Object.keys(incoming);

    // Field names, never values, and never an echo of what was just saved.
    send(response, 200, {
      saved: written.sort(),
      ...(discarded.length === 0 ? {} : { discarded: discarded.sort() }),
      modules: marked(
        await listModules(readConfig(options.configPath), options.sources, options.secrets),
        registry.confirming,
        registry.humanChecks,
        readActivity(options.sources.statusFile).events,
      ),
      canStore: true,
    });
    return;
  }

  const accounting = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/accounts(?:\/(remove|primary))?$/.exec(url.pathname);
  if (request.method === "POST" && accounting !== null) {
    // Writing accounts has the same front door as writing credentials: it needs
    // the store (a new or removed account is secrets), and renaming the
    // primary, which only touches accounts.json, is held to the same rule so
    // there is one rule to remember rather than two.
    if (options.secrets === undefined) {
      send(response, 501, { error: "no_credential_store" });
      return;
    }
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = accounting[1] as string;
    const action = accounting[2];
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    const body = await readJson(request);
    const raw = body?.[action === "remove" ? "account" : "name"];
    const typed = typeof raw === "string" ? raw : "";
    if (!isAccountName(typed)) {
      send(response, 400, {
        error: "bad_account_name",
        message: "An account name is lowercase letters and digits, starting with a letter, up to 24.",
      });
      return;
    }
    // A name the alias needs. Not for removal: a real account called `default`
    // that predates the alias must stay removable.
    const reserved = action === "remove" ? undefined : reservedAccountName(typed);
    if (reserved !== undefined) {
      send(response, 400, { error: "bad_account_name", message: reserved });
      return;
    }
    // Removing `default` means the primary's old name unless an account really has it.
    const primaryName = module.accounts.find((account) => account.primary)?.name;
    const name =
      action === "remove" && primaryName !== undefined
        ? canonicalAccount(typed, primaryName, module.accounts.filter((account) => !account.primary).map((account) => account.name))
        : typed;
    const known = module.accounts.find((account) => account.name === name);

    if (action === undefined) {
      // Only checked here: the account exists once a credential is stored for it.
      if (known !== undefined) {
        send(response, 409, { error: known.primary ? "account_is_primary" : "account_exists" });
        return;
      }
      send(response, 200, { ok: true, name });
      return;
    }

    if (action === "remove") {
      if (known === undefined) {
        send(response, 404, { error: "unknown_account" });
        return;
      }
      if (known.primary) {
        send(response, 400, { error: "cannot_remove_primary" });
        return;
      }
      // Only the store is the panel's to change. Fields that come from suffixed
      // variables in the environment file are the operator's: refusing says
      // which ones to delete there instead of claiming a removal that did
      // nothing.
      const inEnv = known.credentials.filter((field) => field.set && field.storedHere !== true);
      const inStore = known.credentials.some((field) => field.storedHere === true);
      const names = inEnv.map((field) => accountEnvName(field.env, name)).join(", ");
      if (inEnv.length > 0 && !inStore) {
        send(response, 409, {
          error: "account_in_environment",
          message: `Account "${name}" comes from the environment file, which the panel does not edit. Delete ${names} there and restart the server.`,
        });
        return;
      }
      // The account goes with its write grants, so one added later under the
      // same name starts with none. Before the credentials, so a failed write
      // leaves the account as it was. An account that stays (its credentials
      // are also in the environment file) keeps them.
      if (inEnv.length === 0) {
        // An unreadable config may hold grants for this account that cannot be
        // dropped, so the account is not removed: its credentials stay as they are.
        if (refuseUnreadableConfig(response, options.configPath)) return;
        forgetAccountGrants(options.configPath, id, name);
      }
      options.secrets.forget(id, undefined, name);
      if (inEnv.length > 0) {
        send(response, 200, {
          ok: true,
          message: `Stored credentials of "${name}" forgotten. ${names} still come from the environment file; delete them there to remove the account.`,
          modules: await listModules(readConfig(options.configPath), options.sources, options.secrets),
          canStore: true,
        });
        return;
      }
    } else {
      if (options.sources.accountsFile === undefined) {
        send(response, 501, { error: "no_accounts_file" });
        return;
      }
      const others = module.accounts.filter((account) => !account.primary).map((account) => account.name);
      if (others.includes(name)) {
        send(response, 409, { error: "account_exists", message: `"${name}" is already another account of ${id}.` });
        return;
      }
      try {
        setPrimaryAccount(options.sources.accountsFile, id, name, others);
      } catch (error) {
        send(response, 409, { error: "rename_refused", message: error instanceof Error ? error.message : String(error) });
        return;
      }
    }
    send(response, 200, {
      ok: true,
      modules: marked(
        await listModules(readConfig(options.configPath), options.sources, options.secrets),
        registry.confirming,
        registry.humanChecks,
        readActivity(options.sources.statusFile).events,
      ),
      canStore: true,
    });
    return;
  }

  const signingIn = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/oauth\/start$/.exec(url.pathname);
  if (request.method === "POST" && signingIn !== null) {
    if (options.secrets === undefined) {
      send(response, 501, { error: "no_credential_store" });
      return;
    }
    // Conditional on there being a session to compare with: with no front door
    // there is no cookie, and an unconditional check would make the route
    // unusable in that mode.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    if (flow.bound === undefined) {
      send(response, 503, { error: "address_unknown" });
      return;
    }

    const id = signingIn[1] as string;
    const asked = askedAccount(await readJson(request));
    if (asked === null) {
      send(response, 400, { error: "bad_account" });
      return;
    }
    const slot = accountSlotOf(options.sources, options.secrets, id, asked);
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (module.oauth === undefined) {
      send(response, 404, { error: "no_oauth" });
      return;
    }

    // A fixed custom-scheme redirect is captured by the CLI's driven browser,
    // never by this HTTP callback.
    if (module.oauth.redirectUri !== undefined) {
      send(response, 404, { error: "no_oauth" });
      return;
    }

    // Validated before anything is read off the declaration: a malformed one
    // should be refused as malformed, not as a missing client id, and nothing
    // should be minted for it. Checked before the state exists to be redeemed.
    try {
      validateOAuthSpec(module.oauth);
      checkEndpoints(module.oauth);
    } catch (error) {
      if (!(error instanceof OAuthDeclarationError)) throw error;
      send(response, 500, { error: "bad_oauth_declaration", reason: error.message });
      return;
    }

    // A literal public client id the connector declares, or the operator's own
    // pasted into the panel. Only the store is consulted for the latter, because
    // the environment is read for presence and never value.
    // Narrowed here, so a closure sees the store and not `undefined`.
    const secrets = options.secrets;
    const clientId = resolveClientId(module.oauth, (field) => secrets.get(id, field, slot));
    if (clientId === undefined || clientId === "") {
      send(response, 400, { error: "client_id_missing", field: module.oauth.clientIdField });
      return;
    }

    // The slot, not the name: the token lands where this sign-in began even if
    // the primary is renamed while the provider's page is open.
    const { state, challenge } = flow.pending.begin(id, slot);
    send(response, 200, {
      url: authorizationUrl(module.oauth, {
        clientId,
        redirectUri: redirectUriFor(flow.bound, options.publicUrl),
        state,
        challenge,
      }),
    });
    return;
  }

  const switching = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/enabled$/.exec(url.pathname);
  const consenting = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/consent$/.exec(url.pathname);
  const permitting = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/permissions$/.exec(url.pathname);
  const checking = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/check$/.exec(url.pathname);
  if (request.method === "POST" && checking !== null) {
    if (!signedIn) {
      send(response, 401, { error: "sign_in_required" });
      return;
    }
    // A header as well as the cookie: this one costs a real login against
    // somebody's account, so a cross-site post must not be able to trigger it.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = checking[1] as string;
    const asked = askedAccount(await readJson(request));
    if (asked === null) {
      send(response, 400, { error: "bad_account" });
      return;
    }
    if (accountSlotOf(options.sources, options.secrets, id, asked) !== undefined) {
      const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
        (candidate) => candidate.id === id,
      );
      if (module !== undefined && !module.accounts.some((account) => account.name === asked)) {
        send(response, 404, { error: "unknown_account" });
        return;
      }
    }
    const verdict = await checkModule(id, options.sources, asked, options.secrets);
    send(response, 200, verdict.ok ? { ...verdict, ...(await confirmationFor(options, registry.confirming, id, asked)) } : verdict);
    return;
  }

  const loggingIn = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/login$/.exec(url.pathname);
  if (request.method === "POST" && loggingIn !== null) {
    if (options.secrets === undefined) {
      send(response, 501, { error: "no_credential_store" });
      return;
    }
    // Opens a browser on the panel host and stores a credential, so a
    // cross-site post must not be able to trigger it.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = loggingIn[1] as string;
    const asked = askedAccount(await readJson(request));
    if (asked === null) {
      send(response, 400, { error: "bad_account" });
      return;
    }
    const slot = accountSlotOf(options.sources, options.secrets, id, asked);
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (module.oauth === undefined) {
      send(response, 404, { error: "no_oauth" });
      return;
    }
    // The inverse of the `/oauth/start` guard: an HTTP redirect is that route's.
    if (module.oauth.redirectUri === undefined) {
      send(response, 404, { error: "use_http_oauth" });
      return;
    }
    // One per module and account: two accounts may sign in side by side, each
    // opens its own browser, but one account never gets a second.
    const key = `${id}@${slot ?? ""}`;
    if (loginsInFlight.has(key)) {
      send(response, 409, { error: "login_in_progress" });
      return;
    }
    loginsInFlight.add(key);
    try {
      const outcome = await loginModule(id, options.sources, asked, options.secrets);
      send(response, 200, outcome.ok ? { ...outcome, ...(await confirmationFor(options, registry.confirming, id, asked)) } : outcome);
    } finally {
      loginsInFlight.delete(key);
    }
    return;
  }

  // Who a login session belongs to: the panel session that started it. A panel
  // with no front door has no cookie, and there is one anonymous owner then.
  const owner = cookie ?? "";
  const interactive = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/interactive-login$/.exec(url.pathname);
  if (request.method === "POST" && interactive !== null) {
    if (options.secrets === undefined) {
      send(response, 501, { error: "no_credential_store" });
      return;
    }
    // Starts a login against somebody's account and stores a credential.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = interactive[1] as string;
    const body = await readJson(request);
    const asked = askedAccount(body);
    if (asked === null) {
      send(response, 400, { error: "bad_account" });
      return;
    }
    // The page's language, so the login speaks it. Checked against what the
    // page can be in rather than passed along: it ends up on a command line.
    const locale = body?.["locale"];
    if (locale !== undefined && (typeof locale !== "string" || !(LOGIN_LOCALES as readonly string[]).includes(locale))) {
      send(response, 400, { error: "bad_locale" });
      return;
    }
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (module.interactiveLogin !== true) {
      send(response, 404, { error: "no_interactive_login" });
      return;
    }
    const slot = accountSlotOf(options.sources, options.secrets, id, asked);
    // A sign-in against the person's own server needs the address first, saved
    // in the credential form. Said here, with its own code, rather than left to
    // fail inside a browser window that has nowhere to go.
    const urlField = module.credentials.find((field) => field.kind === "serverUrl");
    if (urlField !== undefined) {
      const account = module.accounts.find((candidate) => (slot === undefined ? candidate.primary : candidate.name === slot));
      if (account?.credentials.find((field) => field.name === urlField.name)?.set !== true) {
        send(response, 400, { error: "server_url_missing", field: urlField.name });
        return;
      }
    }
    // An account the module does not list yet may be the one this login creates, as with
    // the browser login, so only the name's shape is checked.
    const started = registry.loginSessions.start(
      options.sources.cli,
      ["login", id, "--io=json", ...(locale === undefined ? [] : ["--lang", locale]), ...accountArgs(options.sources, id, asked, options.secrets)],
      `${id}@${slot ?? ""}`,
      owner,
      // The sign-in stored a credential, so the field names can be confirmed
      // now rather than at the person's next Check.
      () => registry.confirming.track(confirmationFor(options, registry.confirming, id, asked)),
    );
    if ("error" in started) {
      send(response, started.error === "login_in_progress" ? 409 : 429, started);
      return;
    }
    send(response, 200, started);
    return;
  }

  // The owner passes a connector's human check in the Pontix browser; this only
  // opens the page there and watches for the proof, and never touches the page.
  const humanCheck = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/human-check$/.exec(url.pathname);
  if (request.method === "POST" && humanCheck !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = humanCheck[1] as string;
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (module.humanCheck === undefined) {
      send(response, 400, { error: "no_human_check" });
      return;
    }
    const started = registry.humanChecks.start(id, module.humanCheck, owner);
    if ("error" in started) {
      send(response, started.error === "not_supported" ? 501 : 409, started);
      return;
    }
    send(response, 200, started);
    return;
  }

  // A failed connection test of a connector that reads the owner's session from
  // the Pontix browser lands here: this only opens the site's own page there.
  // Signing in is the owner's, so nothing is typed, clicked or solved.
  const browserSignIn = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/browser-sign-in$/.exec(url.pathname);
  if (request.method === "POST" && browserSignIn !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = browserSignIn[1] as string;
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (module.browserSignIn === undefined) {
      send(response, 400, { error: "no_browser_sign_in" });
      return;
    }
    const cdpUrl = options.cdpUrl?.trim();
    if (cdpUrl === undefined || cdpUrl === "") {
      send(response, 501, { error: "not_supported" });
      return;
    }
    try {
      await (options.signInPageOpener ?? openSignInPage())(module.browserSignIn, cdpUrl, module.browserSignInOrigins);
    } catch {
      send(response, 502, { error: "browser_unreachable" });
      return;
    }
    send(response, 200, { ok: true });
    return;
  }

  const checkStatus = /^\/api\/human-checks\/([0-9a-f]{32})$/.exec(url.pathname);
  if (request.method === "GET" && checkStatus !== null) {
    const found = registry.humanChecks.status(checkStatus[1] as string, owner);
    if (found === undefined) {
      send(response, 404, { error: "unknown_session" });
      return;
    }
    send(response, 200, found);
    return;
  }

  const sessionRoute = /^\/api\/login-sessions\/([0-9a-f]{32})\/(events|qr|answer|cancel)$/.exec(url.pathname);
  if (sessionRoute !== null) {
    const sid = sessionRoute[1] as string;
    const action = sessionRoute[2] as string;
    if (request.method === "GET" && action === "events") {
      const after = Number(url.searchParams.get("after") ?? "0");
      const found = registry.loginSessions.events(sid, Number.isInteger(after) && after >= 0 ? after : 0, owner);
      if (found === undefined) {
        send(response, 404, { error: "unknown_session" });
        return;
      }
      send(response, 200, found);
      return;
    }
    if (request.method === "GET" && action === "qr") {
      const seq = Number(url.searchParams.get("seq"));
      const svg = Number.isInteger(seq) ? registry.loginSessions.qr(sid, seq, owner) : undefined;
      if (svg === undefined) {
        send(response, 404, { error: "unknown_qr" });
        return;
      }
      response.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
      response.end(svg);
      return;
    }
    if (request.method === "POST" && (action === "answer" || action === "cancel")) {
      if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
        send(response, 403, { error: "csrf_check_failed" });
        return;
      }
      if (action === "cancel") {
        const found = registry.loginSessions.cancel(sid, owner);
        send(response, found ? 200 : 404, found ? { ok: true } : { error: "unknown_session" });
        return;
      }
      const body = await readJson(request);
      const outcome = registry.loginSessions.answer(sid, body?.["id"], body?.["value"], owner);
      if (outcome === undefined) {
        send(response, 404, { error: "unknown_session" });
      } else if (outcome === "sent") {
        send(response, 200, { ok: true });
      } else {
        send(response, 409, { error: outcome });
      }
      return;
    }
  }

  const updating = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/update$/.exec(url.pathname);
  if (request.method === "POST" && updating !== null) {
    // Runs a package manager on this host, so a cross-site post must not reach it.
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    // Only the id is read from the request: package, version and directory are
    // all derived here.
    const id = updating[1] as string;
    const find = async () =>
      (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
        (candidate) => candidate.id === id,
      );
    const module = await find();
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (registry.layer !== undefined) {
      await updateInPlace(response, options, registry, module);
      return;
    }
    const planned = await registry.updater.plan(module);
    if (!planned.ok) {
      send(response, 409, { error: planned.error, message: planned.message });
      return;
    }
    const outcome = await registry.updater.apply(id, planned);
    if (!outcome.ok) {
      if (outcome.status === 502) console.error(`pontix-panel: update ${id} ${planned.from} -> ${planned.to}: failed`);
      send(response, outcome.status, {
        error: outcome.error,
        message: outcome.message,
        ...(outcome.output === undefined ? {} : { output: outcome.output }),
      });
      return;
    }
    console.error(`pontix-panel: update ${id} ${outcome.from} -> ${outcome.to}: ok`);
    if (module.package !== undefined) registry.updater.forget(module.package);
    const refreshed = await listModules(readConfig(options.configPath), options.sources, options.secrets);
    send(response, 200, {
      ok: true,
      id,
      from: outcome.from,
      to: outcome.to,
      version: refreshed.find((candidate) => candidate.id === id)?.version ?? null,
      // `pontix serve` imported the old code at start; only a restart loads the new.
      restartRequired: true,
      modules: refreshed,
    });
    return;
  }

  const rollingBack = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/rollback$/.exec(url.pathname);
  if (request.method === "POST" && rollingBack !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = rollingBack[1] as string;
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (registry.layer === undefined) {
      send(response, 409, { error: "module_updates_off", message: "In-place connector updates are off on this panel." });
      return;
    }
    if (module.install !== "layer") {
      send(response, 409, { error: "not_layer", message: "This connector was not installed from the panel, so there is no earlier version kept." });
      return;
    }
    let swap: { readonly from: string; readonly to: string };
    try {
      swap = await registry.layer.rollback(id);
      console.error(`pontix-panel: rollback ${id} ${swap.from} -> ${swap.to}: ok (module layer)`);
    } catch (error) {
      refuseLayer(response, id, "rollback", error);
      return;
    }
    send(response, 200, {
      ok: true,
      id,
      from: swap.from,
      to: swap.to,
      version: swap.to,
      // The running server swaps within a couple of seconds; the page asks again.
      live: true,
      modules: await listModules(readConfig(options.configPath), options.sources, options.secrets),
    });
    return;
  }

  const uninstalling = /^\/api\/modules\/([a-z][a-z0-9-]{0,39})\/uninstall$/.exec(url.pathname);
  if (request.method === "POST" && uninstalling !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }
    const id = uninstalling[1] as string;
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    if (registry.layer === undefined) {
      send(response, 409, { error: "module_updates_off", message: "In-place connector updates are off on this panel." });
      return;
    }
    // Only what the layer alone provides: a copy that also lives in a source
    // checkout has no "uninstalled" state.
    if (module.install !== "layer" || module.layerOnly !== true) {
      send(response, 409, { error: "not_layer_only", message: "This connector is part of this checkout and cannot be uninstalled." });
      return;
    }
    await uninstallFromLayer(response, options, registry.layer, module);
    return;
  }

  if (request.method === "POST" && consenting !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }

    const id = consenting[1] as string;
    if (!ID.test(id)) {
      send(response, 400, { error: "bad_module_id" });
      return;
    }

    const body = await readJson(request);
    const asked = body?.["tool"];
    if (typeof asked !== "string" || typeof body?.["allowed"] !== "boolean") {
      send(response, 400, { error: "bad_request" });
      return;
    }

    // The kinds come from what the installed adapter declares now, never from
    // the request: what the operator agrees to is what this tool returns today.
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    const tool = module?.tools.find((candidate) => bareToolName(id, candidate.name) === asked);
    if (module === undefined || tool === undefined) {
      send(response, 404, { error: "unknown_tool" });
      return;
    }
    if (tool.thirdPartyData === undefined || tool.thirdPartyData.length === 0) {
      send(response, 400, { error: "no_third_party_data" });
      return;
    }

    if (refuseUnreadableConfig(response, options.configPath)) return;
    writeConfig(
      options.configPath,
      setConsent(readConfig(options.configPath), id, asked, body["allowed"] === true ? tool.thirdPartyData : undefined),
    );
    send(response, 200, { modules: await listModules(readConfig(options.configPath), options.sources, options.secrets) });
    return;
  }

  if (request.method === "POST" && permitting !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }

    const id = permitting[1] as string;
    if (!ID.test(id)) {
      send(response, 400, { error: "bad_module_id" });
      return;
    }

    const asked = readPermissionRequest(await readJson(request));
    if (asked === undefined) {
      send(response, 400, { error: "bad_request" });
      return;
    }
    // A grant is only ever made with the owner's confirmation in the request,
    // and before anything else is looked at: a client that forgot it is wrong.
    if (asked.op === "addGrant" && !asked.confirmed) {
      send(response, 400, { error: "confirmation_required" });
      return;
    }

    // Tools and accounts are checked against what is installed now, never taken
    // on trust: a rule that names nothing is a typo the owner would not see.
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === id,
    );
    if (module === undefined) {
      send(response, 404, { error: "unknown_module" });
      return;
    }
    const known = module.tools.find((candidate) => bareToolName(id, candidate.name) === asked.tool);
    if ((asked.op === "addGrant" || (asked.op === "addDeny" && asked.tool !== undefined)) && known === undefined) {
      send(response, 404, { error: "unknown_tool" });
      return;
    }
    if (asked.op === "addGrant" && known?.readOnly === true) {
      send(response, 400, { error: "not_a_write_tool" });
      return;
    }
    // The primary is stored as `@primary` however it is asked for, so a rename keeps the rule.
    let account = asked.account;
    if (asked.op === "addGrant" || (asked.op === "addDeny" && account !== undefined)) {
      const target = module.accounts.find((candidate) => candidate.name === account || (candidate.primary && account === PRIMARY_RULE_ACCOUNT));
      if (target === undefined) {
        send(response, 404, { error: "unknown_account" });
        return;
      }
      account = target.primary ? PRIMARY_RULE_ACCOUNT : target.name;
    }

    if (refuseUnreadableConfig(response, options.configPath)) return;
    const edit: PermissionEdit =
      asked.op === "addGrant"
        ? { op: "addGrant", tool: asked.tool as string, account: account as string, confirmedAt: new Date().toISOString() }
        : asked.op === "removeGrant"
          ? { op: "removeGrant", tool: asked.tool as string, account: account as string }
          : { op: asked.op, rule: { ...(asked.access === undefined ? {} : { access: asked.access }), ...(asked.tool === undefined ? {} : { tool: asked.tool }), ...(account === undefined ? {} : { account }) } };
    const result = changePermissions(options.configPath, id, edit);
    if (!result.ok) {
      send(
        response,
        result.reason === "missing" ? 404 : 409,
        { error: result.reason === "unreadable" ? "permissions_unreadable" : result.reason === "missing" ? "no_such_rule" : "ambiguous_rule" },
      );
      return;
    }
    send(response, 200, { modules: await listModules(readConfig(options.configPath), options.sources, options.secrets) });
    return;
  }

  if (request.method === "POST" && switching !== null) {
    if (auth !== undefined && !csrfOk(cookie, request.headers["x-pontix-token"] as string | undefined)) {
      send(response, 403, { error: "csrf_check_failed" });
      return;
    }

    const id = switching[1] as string;
    if (!ID.test(id)) {
      send(response, 400, { error: "bad_module_id" });
      return;
    }

    const body = await readJson(request);
    const enabled = body?.["enabled"] === true;
    if (refuseUnreadableConfig(response, options.configPath)) return;
    writeConfig(options.configPath, toggle(readConfig(options.configPath), id, enabled));
    send(response, 200, { modules: await listModules(readConfig(options.configPath), options.sources, options.secrets) });
    return;
  }

  send(response, 404, { error: "not_found" });
}

/**
 * Where the provider's redirect lands: redeems the state, trades the code and
 * stores the refresh token.
 *
 * Nothing taken from the request — the code, the state — and nothing taken from
 * the exchange is ever written into a response or a log line. The page says
 * what happened and what to do, never what was received.
 */
async function finishSignIn(
  url: URL,
  response: ServerResponse,
  options: PanelOptions,
  flow: OAuthFlow,
  confirming: BackgroundConfirmations,
): Promise<void> {
  if (flow.bound === undefined) {
    sendPage(response, 503, "The panel is still starting", "Wait a moment and sign in again from the panel.");
    return;
  }

  // Redeemed before anything else is looked at, including a refusal from the
  // provider: whatever the outcome, this link has been used.
  const redeemed = flow.pending.redeem(url.searchParams.get("state") ?? "");
  if (redeemed === undefined) {
    // Says nothing about which of unknown, used or expired it was, because
    // telling those apart would tell a guesser something.
    sendPage(
      response,
      400,
      "This sign-in link cannot be used",
      "It was already used or has expired. Start the sign-in again from the panel.",
    );
    return;
  }

  // A state that began at an MCP server's sign-in is finished by its own code: the callback
  // is the same, the exchange is not.
  if (isMcpPending(redeemed.context)) {
    const server = (): McpServerConfig | undefined => {
      try {
        return readConfig(options.configPath).mcpServers?.[redeemed.moduleId];
      } catch {
        return undefined;
      }
    };
    const page = await finishMcpSignIn(redeemed.moduleId, redeemed.context, url.searchParams, { secrets: options.secrets, server });
    sendPage(response, page.status, page.title, page.message);
    return;
  }

  const refused = url.searchParams.get("error");
  if (refused !== null) {
    const code = plainErrorCode(refused);
    sendPage(
      response,
      400,
      "Sign-in was not completed",
      `The provider reported an error${code === undefined ? "" : `: ${code}`}. Nothing was saved. Start again from the panel.`,
    );
    return;
  }

  const code = url.searchParams.get("code");
  if (code === null || code === "") {
    sendPage(response, 400, "Sign-in was not completed", "The provider sent no authorization code. Nothing was saved.");
    return;
  }
  if (options.secrets === undefined) {
    sendPage(response, 501, "Sign-in cannot be saved", "This panel has no credential store to save it in.");
    return;
  }

  try {
    const module = (await listModules(readConfig(options.configPath), options.sources, options.secrets)).find(
      (candidate) => candidate.id === redeemed.moduleId,
    );
    const spec = module?.oauth;
    if (module === undefined || spec === undefined) {
      sendPage(response, 404, "Sign-in cannot be saved", "That connector no longer offers a browser sign-in.");
      return;
    }

    const secrets = options.secrets;
    const account = redeemed.account;
    const clientId = resolveClientId(spec, (field) => secrets.get(module.id, field, account));
    if (clientId === undefined || clientId === "") {
      sendPage(
        response,
        400,
        "Sign-in cannot be saved",
        `The client id (${spec.clientIdField}) is no longer stored. Enter it in the panel and start again.`,
      );
      return;
    }
    const secret =
      spec.clientSecretField === undefined ? undefined : options.secrets.get(module.id, spec.clientSecretField, account);

    const { refreshToken } = await exchangeCode(spec, {
      clientId,
      clientSecret: secret,
      code,
      verifier: redeemed.verifier,
      redirectUri: redirectUriFor(flow.bound, options.publicUrl),
    });
    options.secrets.set(module.id, spec.refreshTokenField, refreshToken, account);
    // Started before the page answers and not waited for: the tab says
    // "connected" at once, and the panel shows the confirmation when it lands.
    confirming.track(confirmationFor(options, confirming, module.id, account));
    sendPage(
      response,
      200,
      `${module.displayName} is connected`,
      "The refresh token is saved. You can close this tab and return to the panel.",
    );
  } catch (error) {
    if (error instanceof OAuthDeclarationError) {
      sendPage(response, 500, "Sign-in cannot be saved", `${error.message} Nothing was saved.`);
      return;
    }
    if (!(error instanceof OAuthExchangeError)) {
      sendPage(response, 500, "Sign-in failed", "Something went wrong inside the panel. Nothing was saved.");
      return;
    }
    if (error.kind === "no_refresh_token") {
      sendPage(
        response,
        502,
        "No refresh token was returned",
        "The provider accepted the sign-in but returned no refresh token, which usually means a grant already exists " +
          "and consent was not asked for again. Remove the app's access in the provider's account settings, then start again.",
      );
      return;
    }
    const why = error.kind === "refused" ? "refused the code" : "could not be reached";
    sendPage(
      response,
      502,
      "Sign-in was not completed",
      `The provider's token endpoint ${why}${error.detail === undefined ? "" : ` (${error.detail})`}. Nothing was saved. Start again from the panel.`,
    );
  }
}

function sendPage(response: ServerResponse, status: number, title: string, message: string): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  response.end(resultPage(title, message));
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Bounded, because an unauthenticated endpoint must not be a memory sink. */
async function readJson(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown> | undefined> {
  // Bytes, decoded once at the end: decoding chunk by chunk would break a
  // character that straddles two chunks, and counting characters would let a
  // multi-byte body past a limit that is meant in bytes.
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const part = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    bytes += part.length;
    if (bytes > limit) {
      request.destroy();
      return undefined;
    }
    chunks.push(part);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The account a request names: undefined when it names none (the primary one),
 * null when what it names is not an account name.
 */
function askedAccount(body: Record<string, unknown> | undefined): string | undefined | null {
  const asked = body?.["account"];
  if (asked === undefined) return undefined;
  return typeof asked === "string" && isAccountName(asked) ? asked : null;
}

/**
 * The one rule for "this connector can be updated in place": the page marks
 * it and the route enforces it, so a button is never shown that the server
 * would refuse.
 */
/**
 * Whether the module layer may update this module in place. The layer only
 * exists in a container, so the install kind does not matter: the official
 * package name is the gate.
 */
function layerInstallable(module: PanelModule): boolean {
  return (
    module.package !== undefined &&
    OFFICIAL_PACKAGE.test(module.package) &&
    module.version !== undefined
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * The update button in a container with the module layer on: installs the
 * registry's own `latest` (never anything the request says) and answers that
 * it is live, because the running server swaps the adapter without a restart.
 */
async function updateInPlace(
  response: ServerResponse,
  options: PanelOptions,
  registry: { readonly updates: UpdateChecker | null; readonly layer: Pick<ModuleLayer, "install"> | undefined },
  module: PanelModule,
): Promise<void> {
  const { id } = module;
  if (!layerInstallable(module)) {
    send(response, 409, { error: "not_layer_installable", message: "Pontix cannot update this connector in place." });
    return;
  }
  const { package: packageName, version: running } = module as PanelModule & { package: string; version: string };
  const latest = registry.updates === null ? null : await registry.updates.latest(packageName);
  const order = latest === null ? null : compareVersions(running, latest);
  if (latest === null || order === null || order >= 0) {
    send(response, 409, { error: "no_update", message: "There is no newer version to install." });
    return;
  }
  try {
    await (registry.layer as Pick<ModuleLayer, "install">).install({ id, version: latest });
  } catch (error) {
    refuseLayer(response, id, `update to ${latest}`, error);
    return;
  }
  console.error(`pontix-panel: update ${id} ${running} -> ${latest}: ok (module layer)`);
  registry.updates?.forget(packageName);
  // The install is done; a failed re-list must not turn it into a failure.
  try {
    const refreshed = await listModules(readConfig(options.configPath), options.sources, options.secrets);
    send(response, 200, { ok: true, id, from: running, to: latest, version: latest, live: true, modules: refreshed });
  } catch (error) {
    console.error(`pontix-panel: update ${id}: installed, but listing modules failed: ${describeError(error)}`);
    send(response, 200, { ok: true, id, from: running, to: latest, version: latest, live: true, refreshed: false });
  }
}

/**
 * The Install button in a container with the module layer on: adds an official
 * connector the image does not bake in. The version is the registry's own
 * `latest` for an id from the live official list (never anything the request
 * says), and the layer applies the checks an update gets. `live` says the layer
 * holds it; whether the running server takes it up depends on whether that server
 * follows the panel's choice, which the panel cannot know, so the page words it
 * as a possibility rather than a fact.
 */
async function installIntoLayer(
  response: ServerResponse,
  options: PanelOptions,
  layer: Pick<ModuleLayer, "install">,
  connector: OfficialConnector,
): Promise<void> {
  const { id, version } = connector;
  try {
    await layer.install({ id, version });
  } catch (error) {
    refuseLayer(response, id, `install ${version}`, error);
    return;
  }
  console.error(`pontix-panel: install ${id} ${version}: ok (module layer)`);
  // The install is done; a failed re-list must not turn it into a failure, or
  // the retry would meet 409 already_installed.
  const refreshed = await (async () => listModules(readConfig(options.configPath), options.sources, options.secrets))().catch(() => null);
  send(response, 200, {
    ok: true,
    id,
    version,
    live: true,
    ...(refreshed === null ? { modulesStale: true } : { modules: refreshed }),
  });
}

/**
 * The Uninstall button: removes a connector that only the module layer has, and
 * switches it off so that installing it again later does not start it unasked.
 * The running server takes it out within seconds; the files go at the next start.
 */
async function uninstallFromLayer(
  response: ServerResponse,
  options: PanelOptions,
  layer: Pick<ModuleLayer, "uninstall">,
  module: PanelModule,
): Promise<void> {
  const { id } = module;
  try {
    const { removed } = await layer.uninstall(id);
    console.error(`pontix-panel: uninstall ${id} ${removed}: ok`);
  } catch (error) {
    refuseLayer(response, id, "uninstall", error);
    return;
  }
  // Best effort: the connector is gone either way, so a config that cannot be
  // written must not turn a done uninstall into a failure. An unreadable config
  // is refused by every writer rather than overwritten here.
  try {
    if (inspectConfig(options.configPath).state !== "unreadable") {
      const config = readConfig(options.configPath);
      if (config.enabled.includes(id)) writeConfig(options.configPath, toggle(config, id, false));
    }
  } catch (error) {
    console.error(`pontix-panel: uninstall ${id}: could not switch it off in the panel config: ${describeError(error)}`);
  }
  // The same rule for the re-list: it runs inside the guard so that a config
  // that cannot be read cannot throw after the uninstall is done.
  const refreshed = await (async () => listModules(readConfig(options.configPath), options.sources, options.secrets))().catch(() => null);
  send(response, 200, { ok: true, id, live: true, ...(refreshed === null ? { modulesStale: true } : { modules: refreshed }) });
}

/** A layer refusal is an answer with its code; anything else is not ours to describe. */
function refuseLayer(response: ServerResponse, id: string, what: string, error: unknown): void {
  if (!(error instanceof LayerRefusal)) {
    // Not ours to describe to the page, but never silent: route and module only, no request data.
    console.error(`pontix-panel: ${what} ${id}: unexpected failure: ${describeError(error)}`);
    throw error;
  }
  console.error(`pontix-panel: ${what} ${id}: refused (${error.code})`);
  const status = error.code === "network" ? 502 : error.code === "install_timeout" ? 504 : error.code === "io" ? 500 : error.code === "no_previous" || error.code === "busy" ? 409 : 422;
  send(response, status, { ok: false, error: error.code, message: error.message });
}

interface PermissionRequest {
  readonly op: "addDeny" | "removeDeny" | "addGrant" | "removeGrant";
  readonly access?: "read" | "write" | "third_party";
  readonly tool?: string;
  readonly account?: string;
  readonly confirmed: boolean;
}

/**
 * The request for `/permissions`, or undefined when it is not exactly one of the
 * four operations: an unknown key or a wrong type is refused rather than guessed.
 */
function readPermissionRequest(body: Record<string, unknown> | undefined): PermissionRequest | undefined {
  if (body === undefined) return undefined;
  const allowed = new Set(["op", "access", "tool", "account", "confirmed"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) return undefined;
  const { op, access, tool, account, confirmed } = body;
  if (op !== "addDeny" && op !== "removeDeny" && op !== "addGrant" && op !== "removeGrant") return undefined;
  if (access !== undefined && access !== "read" && access !== "write" && access !== "third_party") return undefined;
  if (tool !== undefined && (typeof tool !== "string" || tool === "")) return undefined;
  if (account !== undefined && (typeof account !== "string" || account === "")) return undefined;
  if (confirmed !== undefined && typeof confirmed !== "boolean") return undefined;
  // A grant names one tool and one account and carries no access; nothing else may be left out.
  if ((op === "addGrant" || op === "removeGrant") && (tool === undefined || account === undefined || access !== undefined)) return undefined;
  return {
    op,
    ...(access === undefined ? {} : { access }),
    ...(tool === undefined ? {} : { tool }),
    ...(account === undefined ? {} : { account }),
    confirmed: confirmed === true,
  };
}

/** Docker and Podman each leave a marker file at the root of the container. */
export function inContainer(): boolean {
  return existsSync("/.dockerenv") || existsSync("/run/.containerenv");
}

/**
 * Answers 409 `config_unreadable` and returns true when panel.json exists but
 * cannot be read. Every route that writes it asks first: a write would replace
 * the file with everything off and every consent gone. `writeConfig` refuses as
 * well, so a writer that forgets to ask still cannot overwrite it.
 */
function refuseUnreadableConfig(response: ServerResponse, configPath: string): boolean {
  if (inspectConfig(configPath).state !== "unreadable") return false;
  const error = new ConfigUnreadableError(configPath);
  send(response, 409, { error: "config_unreadable", message: error.message, file: basename(configPath) });
  return true;
}
