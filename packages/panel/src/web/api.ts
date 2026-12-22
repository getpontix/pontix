import type { FieldConfirmation } from "../confirmations.js";
import { AREA, REF } from "./download.js";
import type { TokensAnswer, TokenRow } from "./tokens-model.js";
import type { ActivityReport, CatalogItem, ConnectAnswer, FilesAnswer, GuideAnswer, LoginEvent, PanelModule, PontixUpdateAnswer, StartupInstallStatus, UpdatesAnswer, UploadAnswer } from "./contract.js";

export type { LoginEvent };

/**
 * Every call the page makes to the panel.
 *
 * Separated from rendering and from the DOM so each request can be exercised
 * against a stub `fetch` in a test, which is not something the page's old
 * inline script allowed at all.
 */

/** The panel refused a change because panel.json is there but unreadable. Nothing was written. */
export class ConfigUnreadableError extends Error {
  constructor(readonly file: string) {
    super("config_unreadable");
    this.name = "ConfigUnreadableError";
  }
}

/** What one request that changes modules answers with. */
export interface ModulesAnswer {
  readonly modules: readonly PanelModule[];
  /** Absent on older answers; the caller keeps what it had. */
  readonly canStore?: boolean;
  /** Names of saved values a save took away because the server address changed; absent when none. */
  readonly discarded?: readonly string[];
}

export interface Loaded {
  /** The CSRF value, so a session restored from a cookie can still write. */
  readonly token: string | null;
  readonly catalog: readonly CatalogItem[];
  readonly registry: "live" | "offline";
  /** Whether the panel runs in a container, as the catalogue says. Null when it did not say. */
  readonly container: boolean | null;
  readonly modules: readonly PanelModule[];
  readonly canStore: boolean;
  /** The config file's name when the panel cannot read it; null when it can. */
  readonly configUnreadable: string | null;
  /** Enabled connectors that are not installed (yet), each with its own state. Empty when all is well. */
  readonly pendingInstalls: readonly StartupInstallStatus[];
  /** Where the sign-in browser can be watched, when it is not on this machine's own screen. */
  readonly loginViewUrl: string | null;
  /** The same address with the viewer's login in it. Used to open the window, never drawn. */
  readonly loginViewOpenUrl: string | null;
  readonly activity: ActivityReport;
  readonly icons: readonly string[];
}

/** No session. Distinct from a failure, because it is a normal first visit. */
export const SIGNED_OUT = "signed-out";

async function readOrNull<T>(path: string): Promise<T | null> {
  const response = await fetch(path);
  // 401 is an answer, not an error: it means sign in, and the page shows the
  // gate rather than a failure toast.
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as T;
}

/**
 * The catalogue on its own, for a page that changed what is installed: an
 * uninstalled connector has to be offered again with the install descriptor the
 * server works out now, which the page cannot. Null when it cannot be read.
 */
export async function loadCatalog(): Promise<readonly CatalogItem[] | null> {
  try {
    return (await readOrNull<{ connectors: readonly CatalogItem[] }>("/api/catalog"))?.connectors ?? null;
  } catch {
    return null;
  }
}

/**
 * Everything the panel knows, or that there is no session.
 *
 * The three independent reads go together; artwork waits for them, because the
 * ids to ask about are only known once the registry and the module list have
 * arrived. Both lists are asked about: a connector that is installed but absent
 * from the registry still has artwork if somebody supplied a file for it.
 */
export async function loadAll(): Promise<Loaded | typeof SIGNED_OUT> {
  const [session, catalog, modules, activity] = await Promise.all([
    readOrNull<{ signedIn: boolean; token?: string }>("/api/session"),
    readOrNull<{ connectors: readonly CatalogItem[]; registry?: string; container?: boolean }>("/api/catalog"),
    readOrNull<{ modules: readonly PanelModule[]; canStore?: boolean; configUnreadable?: string; pendingInstalls?: readonly StartupInstallStatus[]; loginViewUrl?: string; loginViewOpenUrl?: string }>("/api/modules"),
    readOrNull<ActivityReport>("/api/activity"),
  ]);

  if (modules === null) return SIGNED_OUT;

  const known = catalog === null ? [] : catalog.connectors;
  const ids = [...new Set([...modules.modules.map((m) => m.id), ...known.map((c) => c.id)])];
  const artwork = await readOrNull<{ ids: readonly string[] }>(
    `/api/icons?ids=${encodeURIComponent(ids.join(","))}`,
  );

  return {
    // Asked for on every load, not only at sign-in: the session can outlive the
    // page, and a page that does not know the value cannot write anything.
    token: session?.token ?? null,
    catalog: known,
    registry: catalog?.registry === "offline" ? "offline" : "live",
    container: typeof catalog?.container === "boolean" ? catalog.container : null,
    modules: modules.modules,
    canStore: modules.canStore === true,
    configUnreadable: typeof modules.configUnreadable === "string" ? modules.configUnreadable : null,
    pendingInstalls: Array.isArray(modules.pendingInstalls) ? modules.pendingInstalls : [],
    loginViewUrl: typeof modules.loginViewUrl === "string" ? modules.loginViewUrl : null,
    loginViewOpenUrl: typeof modules.loginViewOpenUrl === "string" ? modules.loginViewOpenUrl : null,
    activity: activity ?? { reported: false, events: [], drift: [] },
    icons: artwork === null ? [] : artwork.ids,
  };
}

/** The activity alone, for the pane to refresh while it is open. Null on any failure: the next tick asks again. */
export async function loadActivity(): Promise<ActivityReport | null> {
  try {
    return await readOrNull<ActivityReport>("/api/activity");
  } catch {
    return null;
  }
}

/**
 * What npm says about the installed connectors, or null when it cannot be read.
 *
 * Asked apart from `loadAll` and never awaited by it: the answer comes from a
 * request the server makes to a registry, and a slow or absent network must not
 * delay the page. Any failure is "no information", not an error to show.
 */
export async function loadUpdates(): Promise<UpdatesAnswer | null> {
  try {
    return await readOrNull<UpdatesAnswer>("/api/updates");
  } catch {
    return null;
  }
}

/** Whether a newer Pontix exists, or null when the panel could not say. Never delays the page. */
export async function loadPontixUpdate(): Promise<PontixUpdateAnswer | null> {
  try {
    return await readOrNull<PontixUpdateAnswer>("/api/pontix-update");
  } catch {
    return null;
  }
}

/**
 * How to reach the MCP server, and its token when the panel has it.
 *
 * Asked only when the Connect pane opens and never by `loadAll`: the token is
 * the one value here that grants access to the user's accounts, so it is not
 * fetched, or held, until somebody goes looking for it. Null when the session
 * is gone or the answer cannot be read.
 */
export async function loadConnect(): Promise<ConnectAnswer | null> {
  try {
    return await readOrNull<ConnectAnswer>("/api/connect");
  } catch {
    return null;
  }
}

/** The CSRF value, or null when the passphrase was refused. */
export async function signIn(passphrase: string): Promise<string | null> {
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase }),
  });
  const body = (await response.json()) as { token?: string };
  return response.ok && body.token !== undefined ? body.token : null;
}

/** Which screen the gate shows. `open` never reaches the gate (nobody is signed out of an open panel). */
export type Door = "setup" | "account" | "passphrase";

/**
 * Asks the server what kind of front door it has. An older server answers with
 * no `door`, and that means the passphrase form it always had. Null only when
 * the server could not be asked at all, which is not the same as "passphrase".
 */
export async function loadDoor(): Promise<Door | null> {
  try {
    const response = await fetch("/api/session");
    if (!response.ok) return null;
    const body = (await response.json()) as { door?: unknown };
    return body.door === "setup" || body.door === "account" ? body.door : "passphrase";
  } catch {
    return null;
  }
}

/** What the server said to a username-and-password call: a session, or a refusal with its code. */
export type CredentialAnswer =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly status: number; readonly error: string };

async function credentialCall(path: string, body: Record<string, string>): Promise<CredentialAnswer> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let parsed: { token?: unknown; error?: unknown } = {};
  try {
    parsed = (await response.json()) as typeof parsed;
  } catch {
    // A body that is not JSON (a proxy's error page) is an unknown refusal, below.
  }
  if (response.ok && typeof parsed.token === "string") return { ok: true, token: parsed.token };
  return { ok: false, status: response.status, error: typeof parsed.error === "string" ? parsed.error : "unknown" };
}

/** Signs in with the owner's account. Throws when the server cannot be reached. */
export function signInAccount(username: string, password: string): Promise<CredentialAnswer> {
  return credentialCall("/api/login", { username, password });
}

/** Creates the owner's account with the code from the server's log. Throws when the server cannot be reached. */
export function setUp(code: string, username: string, password: string): Promise<CredentialAnswer> {
  return credentialCall("/api/setup", { code, username, password });
}

export async function signOut(token: string | null): Promise<void> {
  await fetch("/api/logout", { method: "POST", headers: header(token) });
}

/**
 * Writes credentials, and only the ones passed in.
 *
 * The caller decides what to send. An empty box means "leave what is stored
 * alone", and clearing a stored value is done by sending an empty string
 * deliberately — so which boxes travel is a decision made where the boxes are,
 * not here.
 */
export async function saveCredentials(
  id: string,
  values: Readonly<Record<string, string>>,
  token: string | null,
  /** Another account of the connector; omitted for the primary one. */
  account?: string,
): Promise<ModulesAnswer> {
  return change(
    `/api/modules/${encodeURIComponent(id)}/credentials`,
    account === undefined ? { values } : { values, account },
    token,
  );
}

/** What an account change answered: the refreshed modules, or why it was refused. */
export type AccountAnswer =
  | { readonly ok: true; readonly modules?: readonly PanelModule[]; readonly canStore?: boolean; readonly message?: string }
  | { readonly ok: false; readonly error: string; readonly message?: string };

async function manage(path: string, body: unknown, token: string | null): Promise<AccountAnswer> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as {
    modules?: readonly PanelModule[];
    canStore?: boolean;
    error?: unknown;
    message?: unknown;
  };
  if (!response.ok) {
    return {
      ok: false,
      error: typeof answer.error === "string" ? answer.error : `http_${response.status}`,
      ...(typeof answer.message === "string" ? { message: answer.message } : {}),
    };
  }
  return {
    ok: true,
    ...(answer.modules === undefined ? {} : { modules: answer.modules }),
    ...(answer.canStore === undefined ? {} : { canStore: answer.canStore }),
    ...(typeof answer.message === "string" ? { message: answer.message } : {}),
  };
}

/** Whether a name is free to become an account. Nothing is stored until a credential is. */
export async function addAccount(id: string, name: string, token: string | null): Promise<AccountAnswer> {
  return manage(`/api/modules/${encodeURIComponent(id)}/accounts`, { name }, token);
}

/** Forgets every credential stored for a non-primary account. */
export async function removeAccount(id: string, account: string, token: string | null): Promise<AccountAnswer> {
  return manage(`/api/modules/${encodeURIComponent(id)}/accounts/remove`, { account }, token);
}

/** Names the primary account. Changes no secret. */
export async function renamePrimary(id: string, name: string, token: string | null): Promise<AccountAnswer> {
  return manage(`/api/modules/${encodeURIComponent(id)}/accounts/primary`, { name }, token);
}

export async function switchModule(
  id: string,
  enabled: boolean,
  token: string | null,
): Promise<ModulesAnswer> {
  return change(`/api/modules/${encodeURIComponent(id)}/enabled`, { enabled }, token);
}

/**
 * Allows or revokes one third-party tool. `tool` is the key the list carries as
 * `consentKey`; the server stores the kinds the tool declares, not any sent here.
 */
export async function setToolConsent(
  id: string,
  tool: string,
  allowed: boolean,
  token: string | null,
): Promise<ModulesAnswer> {
  return change(`/api/modules/${encodeURIComponent(id)}/consent`, { tool, allowed }, token);
}

/** What `POST /api/modules/:id/permissions` takes: one change to one connector's rules. */
export interface PermissionRequest {
  readonly op: "addDeny" | "removeDeny" | "addGrant" | "removeGrant";
  readonly access?: "read" | "write" | "third_party";
  readonly tool?: string;
  readonly account?: string;
  /** Only a grant carries it, and only after the owner pressed the button of the dialog. */
  readonly confirmed?: true;
}

export async function changePermissions(id: string, request: PermissionRequest, token: string | null): Promise<ModulesAnswer> {
  return change(`/api/modules/${encodeURIComponent(id)}/permissions`, request, token);
}

/** A save refused because the server address in it cannot be used; `reason` is core's code for why. */
export class ServerUrlRefused extends Error {
  constructor(readonly reason: string) {
    super("invalid_server_url");
    this.name = "ServerUrlRefused";
  }
}

async function change(path: string, body: unknown, token: string | null): Promise<ModulesAnswer> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: JSON.stringify(body),
  });
  if (response.status === 400) {
    const refusal = (await response.json().catch(() => ({}))) as { error?: unknown; reason?: unknown };
    if (refusal.error === "invalid_server_url") {
      throw new ServerUrlRefused(typeof refusal.reason === "string" ? refusal.reason : "generic");
    }
  }
  if (response.status === 409) {
    const refusal = (await response.json().catch(() => ({}))) as { error?: unknown; file?: unknown };
    if (refusal.error === "config_unreadable") {
      throw new ConfigUnreadableError(typeof refusal.file === "string" ? refusal.file : "panel.json");
    }
  }
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as ModulesAnswer;
}

/** Every state-changing request carries the session value in a header too. */
function header(token: string | null): Record<string, string> {
  return { "x-pontix-token": token ?? "" };
}

/**
 * A POST for one account. The primary account sends no body at all, so its
 * request is the one it always was.
 */
function accountPost(token: string | null, account: string | undefined): RequestInit {
  return account === undefined
    ? { method: "POST", headers: header(token) }
    : {
        method: "POST",
        headers: { "content-type": "application/json", ...header(token) },
        body: JSON.stringify({ account }),
      };
}

/** What one connection test answered. */
export interface CheckResult {
  readonly ok: boolean;
  /** Present when the check also confirmed (or failed to confirm) the connector's field names. */
  readonly confirmation?: FieldConfirmation;
  /** A confirmation was started in the background; the modules list says when it ends. */
  readonly confirming?: boolean;
  readonly code?: string;
  readonly problem?: string;
  readonly stage?: "credentials" | "login";
}

/**
 * Logs the connector in, once, to say whether the credentials work.
 *
 * The question somebody has the moment they finish typing a password, and the
 * one that used to need a restart of the whole MCP client to answer.
 */
export async function checkModule(id: string, token: string | null, account?: string): Promise<CheckResult> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/check`, accountPost(token, account));
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as CheckResult;
}

/** What one panel-run browser login answered. */
export interface LoginResult {
  readonly ok: boolean;
  readonly message?: string;
}

/**
 * Asks the panel host to run the CLI browser login for a custom-scheme
 * connector. The request stays open until the login ends, which can be minutes.
 */
export async function loginModule(id: string, token: string | null, account?: string): Promise<LoginResult> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/login`, accountPost(token, account));
  if (!response.ok) {
    // The code is what the page branches on (`login_in_progress`), not the status.
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new SignInError(response.status, typeof body.error === "string" ? body.error : `http_${response.status}`);
  }
  return (await response.json()) as LoginResult;
}

/**
 * A refused sign-in start, with what the server said about why.
 *
 * `change()` reduces every failure to its status, which is enough for a save.
 * Here the body is the point: `client_id_missing` has to name the field the
 * operator must fill in, and a status cannot carry that.
 */
export class SignInError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly field?: string,
    /** The login already running, when the refusal says so and it is this session's own. */
    readonly session?: string,
  ) {
    super(error);
    this.name = "SignInError";
  }
}

/**
 * Asks the panel for the provider's sign-in address.
 *
 * Only the address comes back; nothing in it is kept. The panel holds the
 * matching state and verifier, so the page has nothing to remember but that a
 * sign-in is under way.
 */
export async function startSignIn(
  id: string,
  token: string | null,
  account?: string,
): Promise<{ readonly url: string }> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/oauth/start`, accountPost(token, account));
  const body = (await response.json().catch(() => ({}))) as {
    url?: unknown;
    error?: unknown;
    field?: unknown;
  };
  if (!response.ok) {
    throw new SignInError(
      response.status,
      typeof body.error === "string" ? body.error : `http_${response.status}`,
      typeof body.field === "string" ? body.field : undefined,
    );
  }
  // The address becomes an href when a popup blocker gets in the way, and a
  // `javascript:` href runs script. The server builds https addresses from a
  // checked declaration; the page does not lean on that alone.
  if (typeof body.url !== "string" || !/^https?:\/\//i.test(body.url)) {
    throw new SignInError(response.status, "bad_authorization_url");
  }
  return { url: body.url };
}

/** What `POST /api/modules/:id/update` answered. */
export type UpdateResult =
  | {
      readonly ok: true;
      readonly version: string | null;
      /** True when the server applied it without a restart (the container's module layer). */
      readonly live: boolean;
      readonly modules?: readonly PanelModule[];
    }
  | { readonly ok: false; readonly message: string; readonly error?: string; readonly output?: string };

/**
 * Asks the panel to update one npm-installed connector. Only the id travels:
 * the server derives the package, the version and the command.
 *
 * A refusal or a failed install is an answer, not an exception, because the
 * page has to show what the package manager said.
 */
export async function updateModule(id: string, token: string | null): Promise<UpdateResult> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/update`, {
    method: "POST",
    headers: header(token),
  });
  const body = (await response.json().catch(() => ({}))) as {
    version?: unknown;
    modules?: readonly PanelModule[];
    message?: unknown;
    error?: unknown;
    live?: unknown;
    output?: unknown;
  };
  if (response.ok) {
    return {
      ok: true,
      version: typeof body.version === "string" ? body.version : null,
      live: body.live === true,
      // Absent when the server could not list modules after a success: keep the
      // page's list rather than blank it; the settle that follows reloads it.
      ...(body.modules === undefined ? {} : { modules: body.modules }),
    };
  }
  return {
    ok: false,
    message: typeof body.message === "string" ? body.message : `HTTP ${response.status}`,
    ...(typeof body.error === "string" ? { error: body.error } : {}),
    ...(typeof body.output === "string" && body.output !== "" ? { output: body.output } : {}),
  };
}

/** The module list on its own, for the poll after a live swap. Null when it cannot be read. */
export async function loadModules(): Promise<readonly PanelModule[] | null> {
  try {
    return (await readOrNull<{ modules: readonly PanelModule[] }>("/api/modules"))?.modules ?? null;
  } catch {
    return null;
  }
}

/** What `POST /api/modules/:id/rollback` answered. */
export type RollbackResult =
  | { readonly ok: true; readonly modules?: readonly PanelModule[] }
  | { readonly ok: false; readonly message: string; readonly error?: string };

/** Asks the panel to go back to the one earlier version it keeps for a connector. Only the id travels. */
export async function rollbackModule(id: string, token: string | null): Promise<RollbackResult> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/rollback`, {
    method: "POST",
    headers: header(token),
  });
  const body = (await response.json().catch(() => ({}))) as {
    modules?: readonly PanelModule[];
    message?: unknown;
    error?: unknown;
  };
  if (response.ok) return body.modules === undefined ? { ok: true } : { ok: true, modules: body.modules };
  return {
    ok: false,
    message: typeof body.message === "string" ? body.message : `HTTP ${response.status}`,
    ...(typeof body.error === "string" ? { error: body.error } : {}),
  };
}

/** What `POST /api/modules/:id/uninstall` answered: the same shape as a rollback today. */
export type UninstallResult = RollbackResult;

/** Asks the panel to uninstall a connector only the module layer has. Only the id travels. */
export async function uninstallModule(id: string, token: string | null): Promise<UninstallResult> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/uninstall`, {
    method: "POST",
    headers: header(token),
  });
  const body = (await response.json().catch(() => ({}))) as {
    modules?: readonly PanelModule[];
    message?: unknown;
    error?: unknown;
  };
  if (response.ok) return body.modules === undefined ? { ok: true } : { ok: true, modules: body.modules };
  return {
    ok: false,
    message: typeof body.message === "string" ? body.message : `HTTP ${response.status}`,
    ...(typeof body.error === "string" ? { error: body.error } : {}),
  };
}

/** What `POST /api/catalog/:id/install` answered. */
export type InstallResult =
  | {
      readonly ok: true;
      readonly version: string | null;
      /** True when the running server loads it without a restart (the container's module layer). */
      readonly live: boolean;
      /** Present when the server could re-read the modules after the install. */
      readonly modules?: readonly PanelModule[];
    }
  | { readonly ok: false; readonly error: string; readonly message?: string; readonly output?: string };

/**
 * Asks the panel to install one official connector. Only the id travels: the
 * server checks it against the official list and derives the package, the
 * version and the command itself.
 *
 * Like `updateModule`, a refusal or a failed install is an answer rather than
 * an exception, because the page has to show what the server said.
 */
export async function installConnector(id: string, token: string | null): Promise<InstallResult> {
  const response = await fetch(`/api/catalog/${encodeURIComponent(id)}/install`, {
    method: "POST",
    headers: header(token),
  });
  const body = (await response.json().catch(() => ({}))) as {
    version?: unknown;
    modules?: readonly PanelModule[];
    error?: unknown;
    message?: unknown;
    output?: unknown;
    live?: unknown;
  };
  if (response.ok) {
    return {
      ok: true,
      version: typeof body.version === "string" ? body.version : null,
      live: body.live === true,
      ...(Array.isArray(body.modules) ? { modules: body.modules } : {}),
    };
  }
  return {
    ok: false,
    error: typeof body.error === "string" ? body.error : `http_${response.status}`,
    ...(typeof body.message === "string" ? { message: body.message } : {}),
    ...(typeof body.output === "string" && body.output !== "" ? { output: body.output } : {}),
  };
}

/**
 * Starts `pontix login <id> --io=json` on the panel host and returns the
 * session that carries it. The error names why not (`login_in_progress`,
 * `no_interactive_login`, ...) so the page can say it.
 */
export async function startInteractiveLogin(
  id: string,
  token: string | null,
  account?: string,
  /** The page's language, so the login speaks it. */
  locale?: string,
): Promise<{ readonly session: string }> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/interactive-login`, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: JSON.stringify({ ...(account === undefined ? {} : { account }), ...(locale === undefined ? {} : { locale }) }),
  });
  const body = (await response.json().catch(() => ({}))) as { session?: unknown; error?: unknown };
  if (!response.ok || typeof body.session !== "string") {
    throw new SignInError(
      response.status,
      typeof body.error === "string" ? body.error : `http_${response.status}`,
      undefined,
      // On a 409 this is the running login's id, to resume rather than wait out.
      typeof body.session === "string" ? body.session : undefined,
    );
  }
  return { session: body.session };
}

/**
 * Starts the human check of a connector: the panel opens its page in the Pontix
 * browser and watches for the owner to pass it. The error names why not
 * (`not_supported`, `check_in_progress`, `no_human_check`, ...).
 */
export async function startHumanCheck(id: string, token: string | null): Promise<{ readonly session: string }> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/human-check`, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: "{}",
  });
  const body = (await response.json().catch(() => ({}))) as { session?: unknown; error?: unknown };
  if (!response.ok || typeof body.session !== "string") {
    throw new SignInError(response.status, typeof body.error === "string" ? body.error : `http_${response.status}`);
  }
  return { session: body.session };
}

/** Where a human check stands. */
export interface HumanCheckPoll {
  readonly state: "running" | "done" | "failed" | "timeout" | "cancelled";
  /** English detail of a failure. */
  readonly message?: string;
}

/** The state of a check. Null when the session is gone (a panel restart, or it expired). */
export async function pollHumanCheck(session: string): Promise<HumanCheckPoll | null> {
  const response = await fetch(`/api/human-checks/${encodeURIComponent(session)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as HumanCheckPoll;
}

/** One poll's answer: what is new, whether it is over, and which question is waiting. */
export interface LoginPoll {
  readonly events: readonly LoginEvent[];
  readonly done: boolean;
  readonly pending?: string;
}

/** The events after `after`, and whether the login is over. Null when the session is gone. */
export async function pollLogin(
  session: string,
  after: number,
): Promise<LoginPoll | null> {
  const response = await fetch(`/api/login-sessions/${encodeURIComponent(session)}/events?after=${after}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as LoginPoll;
}

/** Sends one answer to the question the login is waiting on. False when it was not accepted. */
export async function answerLogin(
  session: string,
  questionId: string,
  value: string | boolean,
  token: string | null,
): Promise<boolean> {
  const response = await fetch(`/api/login-sessions/${encodeURIComponent(session)}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: JSON.stringify({ id: questionId, value }),
  });
  return response.ok;
}

/** Ends the login; the panel kills the child and nothing is stored. True when the panel confirmed it. */
export async function cancelLogin(session: string, token: string | null): Promise<boolean> {
  const response = await fetch(`/api/login-sessions/${encodeURIComponent(session)}/cancel`, {
    method: "POST",
    headers: header(token),
  });
  return response.ok;
}

/** What the file area holds and where; null when the session is gone or the answer cannot be read. */
export async function loadFiles(): Promise<FilesAnswer | null> {
  try {
    return await readOrNull<FilesAnswer>("/api/files");
  } catch {
    return null;
  }
}

export type UploadOutcome =
  | { readonly ok: true; readonly file: UploadAnswer }
  /** `error` is the server's code (`file_too_large`, `store_full`, ...), or `network` when no answer came. */
  | { readonly ok: false; readonly error: string };

/**
 * Sends one file into a connector's area.
 *
 * The `File` itself is the body, so the browser streams it from disk instead of
 * this page reading it into memory; the name travels percent-encoded in a
 * header because it may hold any character.
 */
export async function uploadFile(area: string, file: File, token: string | null): Promise<UploadOutcome> {
  // The same shape the server accepts, so nothing else can reach a path; and
  // unencoded, because the `@` of an account is part of the area's name.
  if (!AREA.test(area)) return { ok: false, error: "unknown_area" };
  try {
    const response = await fetch(`/api/files/${area}/uploads`, {
      method: "POST",
      headers: {
        "content-type": file.type === "" ? "application/octet-stream" : file.type,
        "x-pontix-file-name": encodeURIComponent(file.name),
        ...header(token),
      },
      body: file,
    });
    const body = (await response.json().catch(() => ({}))) as Partial<UploadAnswer> & { error?: unknown };
    if (response.ok) {
      // A 2xx that is not the answer this route gives (a proxy's page, a changed
      // server) is not a success to report: the file may well be stored, but
      // the page cannot say what it is, so it says that instead of "undefined".
      return isUploadAnswer(body) ? { ok: true, file: body } : { ok: false, error: "bad_response" };
    }
    return { ok: false, error: typeof body.error === "string" ? body.error : String(response.status) };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Whether an upload's answer has the shape the server gives it, so the page can name the file without guessing. */
export function isUploadAnswer(value: unknown): value is UploadAnswer {
  if (typeof value !== "object" || value === null) return false;
  const answer = value as Record<string, unknown>;
  return (
    typeof answer["area"] === "string" &&
    AREA.test(answer["area"]) &&
    typeof answer["ref"] === "string" &&
    REF.test(answer["ref"]) &&
    typeof answer["name"] === "string" &&
    typeof answer["size"] === "number"
  );
}

/** Deletes one stored file or upload. False when it was not there or the request failed. */
export async function deleteFile(area: string, kind: "stored" | "upload", ref: string, token: string | null): Promise<boolean> {
  if (!AREA.test(area) || !REF.test(ref)) return false;
  try {
    const response = await fetch(`/api/files/${area}/${kind === "upload" ? "uploads/" : ""}${ref}`, {
      method: "DELETE",
      headers: header(token),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Whether the first-run guide is waiting, and the signal that an AI client
 * connected. Null on any failure, which the page treats as "no guide": a panel
 * that cannot answer this must still open on its normal screen.
 */
export async function loadGuide(): Promise<GuideAnswer | null> {
  try {
    const answer = await readOrNull<{ pending?: unknown; connection?: { supported?: unknown; lastAt?: unknown; client?: unknown } }>("/api/guide");
    if (answer === null || answer.pending !== true) return answer === null ? null : { pending: false };
    const connection = answer.connection;
    return {
      pending: true,
      // An older panel has no such block: it supports nothing, and says nothing.
      connection: {
        supported: connection?.supported === true,
        ...(typeof connection?.lastAt === "number" ? { lastAt: connection.lastAt } : {}),
        ...(typeof connection?.client === "string" ? { client: connection.client } : {}),
      },
    };
  } catch {
    return null;
  }
}

/** Ends the guide for good. False when the server could not record it. */
export async function finishGuide(token: string | null): Promise<boolean> {
  try {
    const response = await fetch("/api/guide/finish", { method: "POST", headers: { "content-type": "application/json", ...header(token) }, body: "{}" });
    return response.ok;
  } catch {
    return false;
  }
}

/** The API tokens and what the form can choose from. Null when it cannot be read. */
export async function loadTokens(): Promise<TokensAnswer | null> {
  try {
    return await readOrNull<TokensAnswer>("/api/tokens");
  } catch {
    return null;
  }
}

export type CreateTokenOutcome =
  | { readonly ok: true; readonly secret: string; readonly token: TokenRow }
  | { readonly ok: false; readonly error: string };

/** The one answer that carries a secret. It is handed on to the caller and not kept here. */
export async function createToken(body: unknown, token: string | null): Promise<CreateTokenOutcome> {
  try {
    const response = await fetch("/api/tokens", { method: "POST", headers: { "content-type": "application/json", ...header(token) }, body: JSON.stringify(body) });
    const answer = (await response.json().catch(() => ({}))) as { secret?: unknown; token?: TokenRow; error?: unknown };
    if (response.ok && typeof answer.secret === "string" && answer.token !== undefined) return { ok: true, secret: answer.secret, token: answer.token };
    // Only the panel's own refusal says nothing was made. A proxy's 502, or an
    // answer cut short, can come after the token was stored: that is no answer.
    return { ok: false, error: typeof answer.error === "string" ? answer.error : "unreachable" };
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

export type RevokeTokenOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

export async function revokeToken(id: string, token: string | null): Promise<RevokeTokenOutcome> {
  try {
    const response = await fetch(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE", headers: header(token) });
    if (response.ok) return { ok: true };
    const answer = (await response.json().catch(() => ({}))) as { error?: unknown };
    return { ok: false, error: typeof answer.error === "string" ? answer.error : String(response.status) };
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

/**
 * Asks the panel to open a connector's sign-in site in the Pontix browser, after
 * a connection test found no session. It only opens the page. The error names
 * why not (`not_supported`, `no_browser_sign_in`, `browser_unreachable`, ...).
 */
export async function openBrowserSignIn(id: string, token: string | null): Promise<void> {
  const response = await fetch(`/api/modules/${encodeURIComponent(id)}/browser-sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json", ...header(token) },
    body: "{}",
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => ({}))) as { error?: unknown };
  throw new SignInError(response.status, typeof body.error === "string" ? body.error : `http_${response.status}`);
}
