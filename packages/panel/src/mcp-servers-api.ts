import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  MCP_HEADER_SECRET_NAME,
  MCP_OAUTH_CLIENT,
  MCP_OAUTH_CLIENT_SECRET,
  MCP_OAUTH_SECRET_NAMES,
  McpServerConfigError,
  collidesWithConnector,
  MCP_OAUTH_TOKENS,
  mcpSecretKey,
  mcpSecretModule,
  mcpSecretName,
  parseMcpServers,
  validateMcpServer,
  type Logger,
  type McpServerConfig,
  type PendingAuthorizations,
  type SecretStore,
} from "@pontix/core";
import { ConfigUnreadableError, inspectConfig, readConfig, writeConfig } from "./config.js";
import {
  DEFAULT_TEST_LIMITS,
  defaultDeps,
  secretResolver,
  testHttpServer,
  testStdioServer,
  type McpTestDeps,
  type McpTestLimits,
  type McpTestOutcome,
} from "./mcp-server-test.js";
import { McpSignInError, startMcpSignIn } from "./mcp-oauth.js";
import { readActivity } from "./status.js";

/**
 * The panel's API for external MCP servers (#176): list, add, edit, remove,
 * switch on and off.
 *
 * Two rules run through all of it. A secret value is written to the
 * `SecretStore` under `mcp.<serverId>` and never to `panel.json`, and no answer
 * ever carries one: the list says only whether each is set. And every change to
 * `panel.json` goes through `writeConfig` in one synchronous step, from reading
 * the file to writing it, so two requests cannot lose each other's edit.
 */

export type McpServersRoute =
  | { readonly action: "list" }
  | { readonly action: "add" }
  | { readonly action: "edit" | "remove"; readonly id: string }
  | { readonly action: "enabled" | "test" | "tools" | "result" | "oauthStart"; readonly id: string };

const COLLECTION = "/api/mcp-servers";
const MEMBER = /^\/api\/mcp-servers\/([^/]+)(?:\/(enabled|test|tools|oauth\/start))?$/;
/** Longer than any id that could be valid, so a bad entry's id can still be named for removal. */
const MAX_ID_CHARS = 80;
/** More than a panel form ever sends; the default 4 KB body limit is too small for a tool selection. */
export const MCP_BODY_BYTES = 256 * 1024;

export function parseMcpServersRoute(method: string | undefined, pathname: string): McpServersRoute | undefined {
  if (pathname === COLLECTION) {
    if (method === "GET") return { action: "list" };
    if (method === "POST") return { action: "add" };
    return undefined;
  }
  const match = MEMBER.exec(pathname);
  if (match === null) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(match[1] as string);
  } catch {
    return undefined;
  }
  if (id === "" || id.length > MAX_ID_CHARS) return undefined;
  if (match[2] === "enabled") return method === "PUT" ? { action: "enabled", id } : undefined;
  if (match[2] === "tools") return method === "PUT" ? { action: "tools", id } : undefined;
  if (match[2] === "oauth/start") return method === "POST" ? { action: "oauthStart", id } : undefined;
  if (match[2] === "test") {
    if (method === "POST") return { action: "test", id };
    return method === "GET" ? { action: "result", id } : undefined;
  }
  if (method === "PUT") return { action: "edit", id };
  if (method === "DELETE") return { action: "remove", id };
  return undefined;
}

export interface McpServersApiOptions {
  readonly configPath: string;
  /** Without one, nothing secret can be stored and a request that carries a secret is refused. */
  readonly secrets?: SecretStore | undefined;
  readonly statusFile: string;
  /**
   * Every id a connector uses (installed or in the catalogue): a server may not
   * shadow one. `null` when the installed connectors could not be read, which
   * refuses the add rather than guessing there are none.
   */
  readonly connectorIds: () => Promise<ReadonlySet<string> | null>;
  readonly now?: () => Date;
  /**
   * The directory external servers are installed under (`PONTIX_MCP_SERVERS_DIR`,
   * else `<PONTIX_DATA_DIR>/mcp-servers`), the same one `pontix serve` uses.
   * Absent: "test connection" answers 501, because an install has nowhere to go.
   */
  readonly mcpServersDir?: string | undefined;
  /** What a test runs: the real installer, launcher and client unless a test of the panel hands in fakes. */
  readonly testDeps?: McpTestDeps | undefined;
  readonly testLimits?: Partial<McpTestLimits> | undefined;
  /** Where a failed test's details and the child's stderr go. Absent: the panel's stderr. */
  readonly logger?: Pick<Logger, "warn"> | undefined;
}

export interface McpServersApiContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  /** False when a write must carry the CSRF header; true only for a panel with no front door at all. */
  readonly csrfPassed: boolean;
  /** The JSON body, or undefined when it is missing, not an object, or too large. */
  readonly readBody: (limit: number) => Promise<Record<string, unknown> | undefined>;
  /**
   * The `Host` values this panel answers to, when they are known (see
   * `expectedHosts`); undefined skips that one check. Lowercase, with the port.
   */
  readonly allowedHosts?: ReadonlySet<string> | undefined;
  /**
   * What a sign-in needs from the panel's server: the pending sign-ins shared with
   * the connectors' callback, and the redirect URI. Undefined `redirectUri` is a
   * panel that has not bound its port yet.
   */
  readonly signIn?: { readonly pending: PendingAuthorizations; readonly redirectUri: string | undefined } | undefined;
}

/**
 * The `Host` values the panel is meant to be reached by: its public address when
 * one is configured, and loopback on its own port when it is bound to loopback.
 * Undefined when neither is known (bound to every interface with no public URL),
 * where the check cannot say what is expected.
 */
export function expectedHosts(
  publicUrl: string | undefined,
  bound: { readonly host: string; readonly port: number } | undefined,
): ReadonlySet<string> | undefined {
  const hosts = new Set<string>();
  if (publicUrl !== undefined) {
    try {
      hosts.add(new URL(publicUrl).host.toLowerCase());
    } catch {
      // A malformed public URL was refused at start; nothing to add.
    }
  }
  if (bound !== undefined && (bound.host === "localhost" || bound.host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(bound.host))) {
    for (const name of ["localhost", "127.0.0.1", "[::1]"]) hosts.add(`${name}:${bound.port}`);
  }
  return hosts.size === 0 ? undefined : hosts;
}

/**
 * Why a write must be refused whatever the session says, or undefined.
 *
 * With no front door there is no CSRF token, and a page on another site (or one
 * that rebinds its DNS name to this address) can make a browser send a request
 * here. A write to this section can name any npm package and "test" runs it, so
 * it must come from the panel's own page: JSON only (a cross-site form cannot
 * send it, and fetch with it needs a preflight the panel never grants), an
 * `Origin` that is this panel's own, and a `Host` it expects.
 */
export function crossSiteRefusal(
  request: IncomingMessage,
  allowedHosts: ReadonlySet<string> | undefined,
): { readonly status: number; readonly error: string; readonly message: string } | undefined {
  const host = (request.headers.host ?? "").toLowerCase();
  if (allowedHosts !== undefined && !allowedHosts.has(host)) {
    return { status: 403, error: "host_not_allowed", message: "This panel is not reached by that address." };
  }
  const origin = request.headers.origin;
  if (origin !== undefined) {
    let originHost: string | undefined;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = undefined;
    }
    if (originHost === undefined || originHost !== host) {
      return { status: 403, error: "origin_not_allowed", message: "The request does not come from this panel." };
    }
  }
  if (request.method !== "DELETE") {
    const type = (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") {
      return { status: 415, error: "unsupported_media_type", message: "Send the request as application/json." };
    }
  }
  return undefined;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A request problem the caller answers as it is: a status, a code and a message safe to show. */
export class McpApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "McpApiError";
  }
}

/** What `panel.json` holds for one env var or header: a literal, or a reference into the secret store. */
type Ref = { readonly value: string } | { readonly secret: string; readonly prefix?: string };

/** What a request wants done to the secret store, collected before anything is written. */
type McpServerConfigOAuth = NonNullable<Extract<McpServerConfig, { transport: "http" }>["oauth"]>;

interface SecretPlan {
  readonly set: Map<string, string>;
  readonly forget: Set<string>;
}

/** `toolFingerprint`'s own format. */
const FINGERPRINT = /^sha256-[0-9a-f]{64}$/;
const MAX_TOOLS = 1_000;
const MAX_TOOL_NAME_CHARS = 200;

/**
 * What a test of a server is about: the package and version for stdio, the url
 * for http. A test says nothing about a server whose key has changed since.
 */
function testKey(config: McpServerConfig): string {
  return config.transport === "http" ? `http ${config.url}` : `stdio ${config.package}@${config.version}`;
}

interface SeenTools {
  readonly key: string;
  readonly tools: ReadonlyMap<string, { readonly fingerprint: string; readonly annotations: Readonly<Record<string, unknown>>; readonly readOnly: boolean }>;
}

interface Run {
  readonly runId: string;
  readonly key: string;
  readonly startedAt: number;
  finishedAt?: number;
  outcome?: McpTestOutcome;
}

const STDIO_FIELDS = ["package", "version", "integrity", "bin", "env"];
const HTTP_FIELDS = ["url", "headers", "oauth"];

/** Refuses a field that belongs to the other transport: it would be dropped without a word otherwise. */
function rejectOtherTransport(body: Record<string, unknown>, transport: unknown): void {
  if (transport !== "stdio" && transport !== "http") return;
  for (const key of transport === "stdio" ? HTTP_FIELDS : STDIO_FIELDS) {
    if (body[key] !== undefined) throw new McpApiError(400, "unknown_field", `${key} does not apply to a ${transport} server.`);
  }
}

const defaultLogger: Pick<Logger, "warn"> = {
  warn: (message, meta) => process.stderr.write(`pontix-panel: ${message} ${JSON.stringify(meta ?? {})}\n`),
};

const ENTRY_KEYS: Readonly<Record<string, readonly string[]>> = {
  env: ["value", "secretValue"],
  headers: ["value", "secretValue", "prefix"],
};

export class McpServersApi {
  readonly #options: McpServersApiOptions;
  /**
   * The latest test of each server, running or finished. One at a time per
   * server: a second request joins the running one, so a double click does not
   * install twice, and a result outlives the request that asked for it.
   */
  readonly #runs = new Map<string, Run>();
  /**
   * What the last successful test showed of each server's tools. A tool
   * selection is checked against it: the owner confirms what a test showed, and
   * this is how the panel knows which tools are read-only and what the owner saw.
   * In memory only; after a restart the page tests again.
   */
  readonly #seen = new Map<string, SeenTools>();

  constructor(options: McpServersApiOptions) {
    this.#options = options;
  }

  async handle(route: McpServersRoute, context: McpServersApiContext): Promise<void> {
    const { response } = context;
    try {
      if (route.action !== "list" && route.action !== "result") {
        const refusal = crossSiteRefusal(context.request, context.allowedHosts);
        if (refusal !== undefined) {
          send(response, refusal.status, { error: refusal.error, message: refusal.message });
          return;
        }
        if (!context.csrfPassed) {
          send(response, 403, { error: "csrf_check_failed" });
          return;
        }
      }
      if (route.action === "list") return send(response, 200, this.#list());
      if (route.action === "result") return send(response, 200, this.#result(route.id));
      if (route.action === "test") {
        const run = this.#startTest(route.id);
        return send(response, 202, { runId: run.runId, state: run.outcome === undefined ? "running" : "done" });
      }
      if (route.action === "oauthStart") return send(response, 200, await this.#startSignIn(route.id, context));
      if (route.action === "remove") {
        this.#remove(route.id);
        return send(response, 200, { removed: route.id });
      }
      const body = await context.readBody(MCP_BODY_BYTES);
      if (body === undefined) throw new McpApiError(400, "bad_body", "The request needs a JSON object body.");
      if (route.action === "add") return send(response, 201, { server: await this.#add(body) });
      if (route.action === "tools") return send(response, 200, { server: this.#selectTools(route.id, body) });
      if (route.action === "edit") return send(response, 200, { server: this.#edit(route.id, body) });
      if (route.action === "enabled") return send(response, 200, { server: this.#enable(route.id, body) });
    } catch (error) {
      if (error instanceof McpApiError || error instanceof McpSignInError) {
        send(response, error.status, { error: error.code, message: error.message });
        return;
      }
      throw error;
    }
  }

  // -- reading ---------------------------------------------------------------

  #list(): unknown {
    const read = inspectConfig(this.#options.configPath);
    const invalid = parseMcpServers(read.document["mcpServers"]).errors;
    const status = readStatus(this.#options.statusFile);
    return {
      canStore: this.#options.secrets !== undefined,
      // Whether `pontix serve` has reported, and whether it is up, so the page can say "not running" instead of showing nothing.
      runtime: { reported: status.reported, running: status.running },
      servers: Object.entries(read.config.mcpServers ?? {}).map(([id, config]) => this.#view(id, config, status.servers.get(id))),
      // Entries the file holds that did not validate: shown with the reason so the owner can remove them.
      invalid,
    };
  }

  /** The server as the page sees it: its configuration, which secrets are set, and what the runtime last said. */
  #view(id: string, config: McpServerConfig, live: LiveStatus | undefined): unknown {
    const set = new Set(this.#options.secrets?.fieldsFor(mcpSecretModule(id)) ?? []);
    // Only this server's own key can be "set" here, by the same rule the launch reads it with.
    const isSet = (key: string): boolean => {
      const name = mcpSecretName(id, key);
      return name !== undefined && set.has(name);
    };
    const reference = (entry: Ref) =>
      "secret" in entry
        ? { kind: "secret" as const, set: isSet(entry.secret), ...("prefix" in entry && entry.prefix !== undefined ? { prefix: entry.prefix } : {}) }
        : { kind: "value" as const, value: entry.value };
    const references = (map: Readonly<Record<string, Ref>>) =>
      Object.fromEntries(Object.entries(map).map(([name, entry]) => [name, reference(entry)]));
    const common = {
      id,
      enabled: config.enabled,
      tools: config.tools,
      ...(config.limits === undefined ? {} : { limits: config.limits }),
      ...(config.writeConsent === undefined ? {} : { writeConsent: config.writeConsent }),
      ...(live === undefined ? {} : { status: live }),
    };
    return config.transport === "stdio"
      ? {
          ...common,
          transport: "stdio",
          package: config.package,
          version: config.version,
          ...(config.integrity === undefined ? {} : { integrity: config.integrity }),
          ...(config.bin === undefined ? {} : { bin: config.bin }),
          env: references(config.env),
        }
      : {
          ...common,
          transport: "http",
          url: config.url,
          headers: references(config.headers),
          ...(config.oauth === undefined
            ? {}
            : {
                oauth: {
                  ...(config.oauth.scope === undefined ? {} : { scope: config.oauth.scope }),
                  ...(config.oauth.clientId === undefined ? {} : { clientId: config.oauth.clientId }),
                  ...(config.oauth.clientSecret === undefined ? {} : { clientSecret: reference(config.oauth.clientSecret) }),
                  // Whether a sign-in has stored tokens: never the tokens.
                  signedIn: isSet(mcpSecretKey(id, MCP_OAUTH_TOKENS)),
                },
              }),
        };
  }

  /** The view of one server as the file holds it now; the answer to every write. */
  #viewOf(id: string): unknown {
    const config = readConfig(this.#options.configPath).mcpServers?.[id];
    if (config === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    return this.#view(id, config, readStatus(this.#options.statusFile).servers.get(id));
  }

  // -- writing ---------------------------------------------------------------

  async #add(body: Record<string, unknown>): Promise<unknown> {
    const id = body["id"];
    if (typeof id !== "string") throw new McpApiError(400, "bad_id", "An id is required.");
    rejectUnknown(body, ["id", "transport", "package", "version", "integrity", "bin", "url", "env", "headers", "oauth", "limits"]);
    rejectOtherTransport(body, body["transport"]);
    const connectors = await this.#options.connectorIds();
    if (connectors === null) {
      throw new McpApiError(503, "connectors_unknown", "Could not read which connectors are installed, so the id cannot be checked. Try again.");
    }

    // From here to the write there is no await: the file is read and written in one step.
    const read = this.#writable();
    // A broken entry under this id is not silently overwritten; the owner removes it first.
    const taken = Object.hasOwn(read.document["mcpServers"] ?? {}, id);
    if (taken) throw new McpApiError(409, "already_exists", `An MCP server "${id}" already exists. Remove it first to add it again.`);
    if (collidesWithConnector(id, connectors)) {
      throw new McpApiError(409, "id_taken_by_connector", `"${id}" is the id of a connector; choose another.`);
    }

    const raw: Record<string, unknown> = { enabled: false };
    for (const key of ["transport", "package", "version", "integrity", "bin", "url", "limits"]) {
      if (body[key] !== undefined) raw[key] = body[key];
    }
    const plan: SecretPlan = { set: new Map(), forget: new Set() };
    const field = raw["transport"] === "http" ? "headers" : "env";
    const entries = this.#references(id, body[field], field, new Map(), plan, false);
    if (entries.size > 0) raw[field] = Object.fromEntries(entries);
    const oauth = this.#oauth(id, body["oauth"], undefined, plan);
    if (oauth !== undefined) raw["oauth"] = oauth;
    const config = validate(id, raw);

    this.#commit(id, plan, () => {
      const servers = { ...(read.config.mcpServers ?? {}), [id]: config };
      writeConfig(this.#options.configPath, { ...read.config, mcpServers: servers });
    });
    return this.#viewOf(id);
  }

  #edit(id: string, body: Record<string, unknown>): unknown {
    const read = this.#writable();
    const current = read.config.mcpServers?.[id];
    if (current === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    // Tools, consent and the switch have their own routes, which carry the checks they need.
    rejectUnknown(body, ["transport", "package", "version", "integrity", "bin", "url", "env", "headers", "oauth", "limits"]);
    if (body["transport"] !== undefined && body["transport"] !== current.transport) {
      throw new McpApiError(400, "transport_fixed", "A server's transport cannot change; remove it and add it again.");
    }
    rejectOtherTransport(body, current.transport);

    const raw: Record<string, unknown> = { ...current };
    for (const key of ["package", "version", "integrity", "bin", "url", "limits"]) {
      if (!(key in body)) continue;
      const value = body[key];
      if (value === null) delete raw[key];
      else raw[key] = value;
    }
    // A pin vouches for the bytes of one version. A different package or version
    // without a new pin would be checked against the old one and always fail.
    const moved =
      current.transport === "stdio" &&
      (("package" in body && body["package"] !== current.package) || ("version" in body && body["version"] !== current.version));
    if (moved && !("integrity" in body)) delete raw["integrity"];

    const plan: SecretPlan = { set: new Map(), forget: new Set() };
    const field = current.transport === "http" ? "headers" : "env";
    if (body[field] !== undefined) {
      const existing = new Map(Object.entries(current.transport === "http" ? current.headers : current.env));
      const merged = this.#references(id, body[field], field, existing, plan, true);
      raw[field] = Object.fromEntries(merged);
    }
    if ("oauth" in body && current.transport === "http") {
      const oauth = this.#oauth(id, body["oauth"], current.oauth, plan);
      if (oauth === undefined) delete raw["oauth"];
      else raw["oauth"] = oauth;
    }
    // Tokens and a registered client belong to one server address and one client: another one needs a new sign-in.
    if (current.transport === "http" && current.oauth !== undefined) {
      const next = raw["oauth"] as { clientId?: string } | undefined;
      if (raw["url"] !== current.url || (next !== undefined && next.clientId !== current.oauth.clientId)) {
        plan.forget.add(MCP_OAUTH_TOKENS);
        plan.forget.add(MCP_OAUTH_CLIENT);
      }
    }
    const config = validate(id, raw);

    this.#commit(id, plan, () => {
      const servers = { ...(read.config.mcpServers ?? {}), [id]: config };
      writeConfig(this.#options.configPath, { ...read.config, mcpServers: servers });
    });
    return this.#viewOf(id);
  }

  /**
   * The `oauth` object the file should hold, from the request's. `undefined`: none (a new server
   * without one, or `null` on an edit, which also forgets every `oauth_*` secret). On an edit a
   * field the request leaves out is kept, `null` clears it, and a new `clientSecret.secretValue`
   * replaces the stored one.
   */
  #oauth(id: string, requested: unknown, current: McpServerConfigOAuth | undefined, plan: SecretPlan): Record<string, unknown> | undefined {
    if (requested === undefined) return current === undefined ? undefined : { ...current };
    if (requested === null) {
      if (current === undefined) return undefined;
      for (const name of MCP_OAUTH_SECRET_NAMES) plan.forget.add(name);
      return undefined;
    }
    if (!isRecord(requested)) throw new McpApiError(400, "bad_oauth", "oauth must be an object, or null to remove it.");
    for (const key of Object.keys(requested)) {
      if (!["scope", "clientId", "clientSecret"].includes(key)) throw new McpApiError(400, "bad_oauth", `oauth.${key} is not a known field.`);
    }
    const result: Record<string, unknown> = { ...current };
    for (const key of ["scope", "clientId"] as const) {
      if (!(key in requested)) continue;
      if (requested[key] === null) delete result[key];
      else result[key] = requested[key];
    }
    if ("clientSecret" in requested) {
      const secret = requested["clientSecret"];
      if (secret === null) {
        delete result["clientSecret"];
        plan.forget.add(MCP_OAUTH_CLIENT_SECRET);
      } else {
        if (!isRecord(secret) || Object.keys(secret).some((key) => key !== "secretValue")) {
          throw new McpApiError(400, "bad_oauth", "oauth.clientSecret must be { secretValue }, or null to remove it.");
        }
        const value = secret["secretValue"];
        if (typeof value !== "string" || value === "") {
          throw new McpApiError(400, "bad_oauth", "oauth.clientSecret.secretValue must be a non-empty string; use null to remove it.");
        }
        if (this.#options.secrets === undefined) {
          throw new McpApiError(501, "no_credential_store", "This panel has nowhere to keep a secret; set PONTIX_SECRET_KEY.");
        }
        plan.set.set(MCP_OAUTH_CLIENT_SECRET, value);
        result["clientSecret"] = { secret: mcpSecretKey(id, MCP_OAUTH_CLIENT_SECRET) };
      }
    }
    return result;
  }

  /** Starts the sign-in: the address to open at the server's authorization page. */
  async #startSignIn(id: string, context: McpServersApiContext): Promise<{ authorizationUrl: string }> {
    const config = readConfig(this.#options.configPath).mcpServers?.[id];
    if (config === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    if (config.transport !== "http" || config.oauth === undefined) {
      throw new McpApiError(400, "not_oauth", `"${id}" does not sign in with OAuth.`);
    }
    const signIn = context.signIn;
    if (signIn === undefined || signIn.redirectUri === undefined) {
      throw new McpApiError(503, "address_unknown", "The panel is still starting; try again in a moment.");
    }
    return startMcpSignIn(config, id, { pending: signIn.pending, redirectUri: signIn.redirectUri, secrets: this.#options.secrets });
  }

  #enable(id: string, body: Record<string, unknown>): unknown {
    const enabled = body["enabled"];
    if (typeof enabled !== "boolean") throw new McpApiError(400, "bad_enabled", "enabled must be true or false.");
    const read = this.#writable();
    const current = read.config.mcpServers?.[id];
    if (current === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    writeConfig(this.#options.configPath, { ...read.config, mcpServers: { ...read.config.mcpServers, [id]: { ...current, enabled } } });
    return this.#viewOf(id);
  }

  /**
   * Starts a test in the background (or joins the one running) and returns it.
   * Installing can take minutes, so the request does not wait: `#result` answers
   * later, and the outcome is kept even if nobody was still asking.
   *
   * A test always ends with an outcome, `ok: false` carrying a code and a safe
   * message when the server could not be reached: "this package would not start"
   * is the result of a test, not a failure of the request. Testing never writes
   * `panel.json`: the observed integrity comes back for the owner to pin with an
   * explicit edit, so a pin is always something a person agreed to.
   */
  #startTest(id: string): Run {
    const config = readConfig(this.#options.configPath).mcpServers?.[id];
    if (config === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    const rootDir = this.#options.mcpServersDir;
    // Only a stdio server installs anything; a remote one needs no directory.
    if (config.transport === "stdio" && rootDir === undefined) {
      throw new McpApiError(501, "no_data_dir", "Set PONTIX_DATA_DIR (or PONTIX_MCP_SERVERS_DIR) so the panel has somewhere to install the server.");
    }
    // Join a run only while it tests what the file names now. A run of a package,
    // version or url the owner has since changed is left to finish unseen: a new
    // run replaces it, and its outcome is dropped when it lands.
    const key = testKey(config);
    const running = this.#runs.get(id);
    if (running !== undefined && running.outcome === undefined && running.key === key) return running;

    const run: Run = { runId: randomUUID(), key, startedAt: Date.now() };
    this.#runs.set(id, run);
    const store = this.#options.secrets;
    const resolveSecret = secretResolver(id, (name) => store?.get(mcpSecretModule(id), name));
    const logger = this.#options.logger ?? defaultLogger;
    void (async () => {
      let outcome: McpTestOutcome;
      try {
        const deps = this.#options.testDeps ?? (await defaultDeps());
        const limits = { ...DEFAULT_TEST_LIMITS, ...this.#options.testLimits };
        outcome =
          config.transport === "http"
            ? await testHttpServer({ id, config, resolveSecret, logger }, deps, limits)
            : await testStdioServer({ id, config, rootDir: rootDir as string, resolveSecret, logger }, deps, limits);
      } catch {
        // Not reachable by design (the test catches its own failures); a run must still end.
        outcome = { ok: false, error: { code: "test_failed", message: "The test could not be completed." } };
      }
      // A server removed or tested again meanwhile no longer owns this run.
      if (this.#runs.get(id) !== run) return;
      run.outcome = outcome;
      run.finishedAt = Date.now();
      if (outcome.ok) {
        this.#seen.set(id, {
          key,
          tools: new Map(outcome.tools.map((tool) => [tool.name, { fingerprint: tool.fingerprint, annotations: tool.annotations, readOnly: tool.access === "read-only" }])),
        });
      }
    })();
    return run;
  }

  /** The latest test of the server as the file holds it now: still running, or its outcome. */
  #result(id: string): unknown {
    const config = readConfig(this.#options.configPath).mcpServers?.[id];
    if (config === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    const run = this.#runs.get(id);
    // A test of other bytes (or another url) than the ones configured now says nothing about them.
    if (run === undefined || run.key !== testKey(config)) {
      throw new McpApiError(404, "no_test", `"${id}" has not been tested since it last changed.`);
    }
    if (run.outcome === undefined) return { state: "running", runId: run.runId, startedAt: run.startedAt };
    return { state: "done", runId: run.runId, startedAt: run.startedAt, finishedAt: run.finishedAt, ...run.outcome };
  }

  /**
   * Saves which tools are exposed. Turning a tool on that may write needs the
   * owner's consent in the same request, naming the fingerprint they saw; turning
   * it off removes the consent.
   *
   * The panel cannot recompute a fingerprint (it has not the tool in hand), so it
   * checks what it can: against the last test it must be the fingerprint that
   * test showed, and the annotations stored are the ones that test showed, not
   * the caller's. Without a test to check against it stores what it was told.
   * Either way the running server decides what is served: it recomputes the
   * fingerprint from the live tool and serves a write tool only while it matches.
   */
  #selectTools(id: string, body: Record<string, unknown>): unknown {
    rejectUnknown(body, ["tools", "consent"]);
    const wanted = body["tools"];
    if (!isRecord(wanted)) throw new McpApiError(400, "bad_tools", "tools must be an object of tool name to true or false.");
    const consents = body["consent"] ?? {};
    if (!isRecord(consents)) throw new McpApiError(400, "bad_consent", "consent must be an object of tool name to its consent.");
    if (Object.keys(wanted).length > MAX_TOOLS) throw new McpApiError(400, "bad_tools", `At most ${MAX_TOOLS} tools can be saved at once.`);

    const read = this.#writable();
    const current = read.config.mcpServers?.[id];
    if (current === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    for (const name of Object.keys(consents)) {
      if (wanted[name] !== true) throw new McpApiError(400, "bad_consent", `Consent for "${name}" needs the tool to be turned on in the same request.`);
    }

    const seen = this.#seen.get(id);
    const shown = seen !== undefined && seen.key === testKey(current) ? seen.tools : undefined;
    const tools = new Map(Object.entries(current.tools));
    const consent = new Map(Object.entries(current.writeConsent ?? {}));
    const now = (this.#options.now?.() ?? new Date()).toISOString();

    for (const [name, on] of Object.entries(wanted)) {
      if (name === "" || name.length > MAX_TOOL_NAME_CHARS) throw new McpApiError(400, "bad_tools", "A tool name is empty or too long.");
      if (typeof on !== "boolean") throw new McpApiError(400, "bad_tools", `tools.${name} must be true or false.`);
      tools.set(name, on);
      if (!on) {
        consent.delete(name);
        continue;
      }
      const known = shown?.get(name);
      const stored = consent.get(name);
      // Read-only per the last test, else per the annotations the owner confirmed earlier.
      const readOnly = known !== undefined ? known.readOnly : stored?.annotations["readOnlyHint"] === true;
      if (readOnly) {
        // Read-only needs no consent, and any old one no longer says anything.
        consent.delete(name);
        continue;
      }
      // Saving a tool that is already on changes nothing and never asks again,
      // so a page that re-sends the whole selection (or a panel that restarted
      // and forgot its last test) cannot be locked out. What a changed tool is
      // served as is decided by the running server's fingerprint check; to
      // confirm a changed tool the owner sends the consent for it.
      if (current.tools[name] === true && !(name in consents)) continue;

      const given = consents[name];
      if (!isRecord(given)) {
        throw new McpApiError(400, "consent_required", `"${name}" may write; turning it on needs your consent, naming the fingerprint you were shown.`);
      }
      const fingerprint = given["fingerprint"];
      if (typeof fingerprint !== "string" || !FINGERPRINT.test(fingerprint)) {
        throw new McpApiError(400, "bad_consent", `The consent for "${name}" needs the fingerprint the test showed.`);
      }
      if (known !== undefined && known.fingerprint !== fingerprint) {
        throw new McpApiError(409, "stale_fingerprint", `"${name}" changed since you were shown it; test the server again and confirm what it shows now.`);
      }
      const annotations = known?.annotations ?? given["annotations"];
      if (!isRecord(annotations)) throw new McpApiError(400, "bad_consent", `The consent for "${name}" needs the annotations as shown.`);
      consent.set(name, { confirmedAt: now, annotations, fingerprint });
    }

    // The old consent map is left out and rebuilt: the key must not outlive its last entry.
    const { writeConsent: _before, ...base } = current;
    const next = validate(id, {
      ...base,
      tools: Object.fromEntries(tools),
      ...(consent.size === 0 ? {} : { writeConsent: Object.fromEntries(consent) }),
    });
    writeConfig(this.#options.configPath, { ...read.config, mcpServers: { ...read.config.mcpServers, [id]: next } });
    return this.#viewOf(id);
  }

  /**
   * Removes the entry, even one that failed to parse (nothing else can: a write
   * carries such an entry over), and everything stored for it.
   */
  #remove(id: string): void {
    const read = this.#writable();
    const rawServers = read.document["mcpServers"];
    const known = Object.hasOwn(read.config.mcpServers ?? {}, id);
    const broken = parseMcpServers(rawServers).errors.some((error) => error.id === id);
    if (!known && !broken) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    const servers = Object.fromEntries(Object.entries(read.config.mcpServers ?? {}).filter(([key]) => key !== id));
    writeConfig(this.#options.configPath, { ...read.config, mcpServers: servers }, { dropMcpServers: [id] });
    this.#runs.delete(id);
    this.#seen.delete(id);
    // After the config: a secret outliving its entry is harmless, an entry
    // pointing at a secret that is gone is a server that cannot start.
    try {
      this.#options.secrets?.forget(mcpSecretModule(id));
    } catch {
      // A broken entry can have an id the store would not accept; then it holds nothing.
    }
  }

  // -- helpers ---------------------------------------------------------------

  /** The config as it is now, refusing when panel.json cannot be read (a write would replace it). */
  #writable(): ReturnType<typeof inspectConfig> {
    const read = inspectConfig(this.#options.configPath);
    if (read.state === "unreadable") throw new ConfigUnreadableError(this.#options.configPath);
    return read;
  }

  /**
   * Turns a request's `env` or `headers` into the references the file holds, and
   * records in `plan` what the store must change. `existing` is what the entry
   * has now: a name the request leaves out is kept, `null` removes the name and
   * its secret, and a value replaces it.
   */
  #references(
    id: string,
    requested: unknown,
    field: "env" | "headers",
    existing: ReadonlyMap<string, Ref>,
    plan: SecretPlan,
    editing: boolean,
  ): Map<string, Ref> {
    const result = new Map(existing);
    if (requested === undefined) return result;
    if (!isRecord(requested)) throw new McpApiError(400, `bad_${field}`, `${field} must be an object.`);
    for (const [name, raw] of Object.entries(requested)) {
      const previous = existing.get(name);
      // The store name of the secret a name held before, which is what must go with it.
      const held = previous !== undefined && "secret" in previous ? mcpSecretName(id, previous.secret) : undefined;
      if (raw === null) {
        if (!editing) throw new McpApiError(400, `bad_${field}`, `${field}.${name} cannot be cleared on a new server.`);
        result.delete(name);
        if (held !== undefined) plan.forget.add(held);
        continue;
      }
      const entry = readEntry(field, name, raw);
      if ("value" in entry) {
        result.set(name, { value: entry.value });
        // A name that held a secret and now holds a plain value must not leave the secret behind.
        if (held !== undefined) plan.forget.add(held);
        continue;
      }
      if (this.#options.secrets === undefined) {
        throw new McpApiError(501, "no_credential_store", "This panel has nowhere to keep a secret; set PONTIX_SECRET_KEY.");
      }
      // A header's secret is stored under its name with `-` read as `_` (`X-Api-Key` is `X_Api_Key`), since
      // the store only holds letters, digits and underscores; saying so now beats a store error halfway through.
      const secretName = field === "headers" ? name.replaceAll("-", "_") : name;
      if (field === "headers" && !MCP_HEADER_SECRET_NAME.test(secretName)) {
        throw new McpApiError(
          400,
          "bad_secret_name",
          `The ${name} header cannot hold a stored secret: its name must start with a letter and use only letters, digits, hyphens and underscores (up to 64).`,
        );
      }
      plan.set.set(secretName, entry.secretValue);
      result.set(name, { secret: mcpSecretKey(id, secretName), ...(entry.prefix === undefined ? {} : { prefix: entry.prefix }) });
    }
    if (field === "headers") this.#refuseSharedSecret(result);
    return result;
  }

  /** Two headers cannot share one stored secret (`X-Api-Key` and `X_Api_Key` both read `X_Api_Key`): replacing one would change the other. */
  #refuseSharedSecret(headers: ReadonlyMap<string, Ref>): void {
    const owner = new Map<string, string>();
    for (const [name, entry] of headers) {
      if (!("secret" in entry)) continue;
      const other = owner.get(entry.secret);
      if (other !== undefined) {
        throw new McpApiError(400, "invalid_server", `The ${other} and ${name} headers would share one stored secret; rename one of them.`);
      }
      owner.set(entry.secret, name);
    }
  }

  /**
   * Applies the store changes, then `write`, and puts the store back as it was
   * if `write` fails: a value the owner typed must not be left behind by a
   * request that was refused.
   */
  #commit(id: string, plan: SecretPlan, write: () => void): void {
    const store = this.#options.secrets;
    const module = mcpSecretModule(id);
    const undo: Array<() => void> = [];
    const restore = () => {
      for (const step of undo.reverse()) {
        try {
          step();
        } catch {
          // Best effort: the original failure is the one worth reporting.
        }
      }
    };
    try {
      if (store !== undefined) {
        for (const [name, value] of plan.set) {
          const before = store.get(module, name);
          try {
            store.set(module, name, value);
          } catch {
            throw new McpApiError(400, "bad_secret_name", `"${name}" cannot be used as the name of a stored secret.`);
          }
          undo.push(() => (before === undefined ? store.forget(module, name) : store.set(module, name, before)));
        }
        for (const name of plan.forget) {
          if (plan.set.has(name)) continue;
          const before = store.get(module, name);
          store.forget(module, name);
          if (before !== undefined) undo.push(() => store.set(module, name, before));
        }
      }
      write();
    } catch (error) {
      restore();
      throw error;
    }
  }
}

function validate(id: string, raw: Record<string, unknown>): McpServerConfig {
  try {
    return validateMcpServer(id, raw);
  } catch (error) {
    if (error instanceof McpServerConfigError) throw new McpApiError(400, "invalid_server", error.reason);
    throw error;
  }
}

function rejectUnknown(body: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw new McpApiError(400, "unknown_field", `${key} is not a field of an MCP server request.`);
  }
}

function readEntry(field: "env" | "headers", name: string, raw: unknown): { readonly value: string } | { readonly secretValue: string; readonly prefix?: string } {
  const bad = (what: string): never => {
    throw new McpApiError(400, `bad_${field}`, `${field}.${name} ${what}`);
  };
  if (!isRecord(raw)) return bad("must be an object, or null to remove it.");
  for (const key of Object.keys(raw)) {
    if (!(ENTRY_KEYS[field] as readonly string[]).includes(key)) bad(`has an unknown key "${key}".`);
  }
  const hasValue = "value" in raw;
  const hasSecret = "secretValue" in raw;
  if (hasValue === hasSecret) return bad("needs either value or secretValue.");
  if (hasValue) {
    if (typeof raw["value"] !== "string") bad("value must be a string.");
    if ("prefix" in raw) bad("prefix applies only to a secret.");
    return { value: raw["value"] as string };
  }
  const secretValue = raw["secretValue"];
  // An empty box is not a secret; removing one is `null`, said on purpose.
  if (typeof secretValue !== "string" || secretValue === "") bad("secretValue must be a non-empty string; use null to remove it.");
  const prefix = raw["prefix"];
  if (prefix !== undefined && typeof prefix !== "string") bad("prefix must be a string.");
  return { secretValue: secretValue as string, ...(typeof prefix === "string" ? { prefix } : {}) };
}

/** What the running server last said about one external server. Only these fields are read; nothing else is passed on. */
export interface LiveStatus {
  readonly state: string;
  readonly problem?: string;
  /** What kind of problem, when the panel acts on it: `sign_in_required` or `missing_secret`. */
  readonly problemCode?: string;
  readonly listing?: string;
  readonly tools: readonly string[];
  readonly toolCount: number;
  readonly needsConsent: readonly string[];
}

interface ReadStatus {
  readonly reported: boolean;
  readonly running: boolean | undefined;
  readonly servers: ReadonlyMap<string, LiveStatus>;
}

/** The `mcpServers` of the status file, read leniently: it is written by another process and can be old or half there. */
function readStatus(path: string): ReadStatus {
  const activity = readActivity(path);
  const servers = new Map<string, LiveStatus>();
  if (activity.reported) {
    try {
      const listed = (JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: unknown }).mcpServers;
      for (const item of Array.isArray(listed) ? listed : []) {
        if (!isRecord(item) || typeof item["id"] !== "string" || typeof item["state"] !== "string") continue;
        const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []);
        const tools = names(item["tools"]);
        servers.set(item["id"], {
          state: item["state"],
          ...(typeof item["problem"] === "string" ? { problem: item["problem"] } : {}),
          ...(typeof item["problemCode"] === "string" ? { problemCode: item["problemCode"] } : {}),
          ...(typeof item["listing"] === "string" ? { listing: item["listing"] } : {}),
          tools,
          toolCount: tools.length,
          needsConsent: names(item["needsConsent"]),
        });
      }
    } catch {
      // Unreadable between the two reads: no live status this time.
    }
  }
  return { reported: activity.reported, running: activity.running, servers };
}
