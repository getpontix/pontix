import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  McpServerConfigError,
  collidesWithConnector,
  mcpSecretKey,
  mcpSecretModule,
  parseMcpServers,
  validateMcpServer,
  type McpServerConfig,
  type SecretStore,
} from "@pontix/core";
import { ConfigUnreadableError, inspectConfig, readConfig, writeConfig } from "./config.js";
import {
  DEFAULT_TEST_LIMITS,
  defaultDeps,
  secretResolver,
  testStdioServer,
  type McpTestDeps,
  type McpTestLimits,
} from "./mcp-server-test.js";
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
  | { readonly action: "enabled" | "test"; readonly id: string };

const COLLECTION = "/api/mcp-servers";
const MEMBER = /^\/api\/mcp-servers\/([^/]+)(?:\/(enabled|test))?$/;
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
  if (match[2] === "test") return method === "POST" ? { action: "test", id } : undefined;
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
}

export interface McpServersApiContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  /** False when a write must carry the CSRF header; true only for a panel with no front door at all. */
  readonly csrfPassed: boolean;
  /** The JSON body, or undefined when it is missing, not an object, or too large. */
  readonly readBody: (limit: number) => Promise<Record<string, unknown> | undefined>;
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
interface SecretPlan {
  readonly set: Map<string, string>;
  readonly forget: Set<string>;
}

const ENTRY_KEYS: Readonly<Record<string, readonly string[]>> = {
  env: ["value", "secretValue"],
  headers: ["value", "secretValue", "prefix"],
};

export class McpServersApi {
  readonly #options: McpServersApiOptions;
  /** Servers being tested now: one test at a time per server, so a double click does not install twice. */
  readonly #testing = new Set<string>();

  constructor(options: McpServersApiOptions) {
    this.#options = options;
  }

  async handle(route: McpServersRoute, context: McpServersApiContext): Promise<void> {
    const { response } = context;
    try {
      if (route.action !== "list" && !context.csrfPassed) {
        send(response, 403, { error: "csrf_check_failed" });
        return;
      }
      if (route.action === "list") return send(response, 200, this.#list());
      if (route.action === "test") return send(response, 200, await this.#test(route.id));
      if (route.action === "remove") {
        this.#remove(route.id);
        return send(response, 200, { removed: route.id });
      }
      const body = await context.readBody(MCP_BODY_BYTES);
      if (body === undefined) throw new McpApiError(400, "bad_body", "The request needs a JSON object body.");
      if (route.action === "add") return send(response, 201, { server: await this.#add(body) });
      if (route.action === "edit") return send(response, 200, { server: this.#edit(route.id, body) });
      if (route.action === "enabled") return send(response, 200, { server: this.#enable(route.id, body) });
    } catch (error) {
      if (error instanceof McpApiError) {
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
    const reference = (entry: Ref) =>
      "secret" in entry
        ? { kind: "secret" as const, set: set.has(entry.secret.slice(mcpSecretKey(id, "").length)), ...("prefix" in entry && entry.prefix !== undefined ? { prefix: entry.prefix } : {}) }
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
      : { ...common, transport: "http", url: config.url, headers: references(config.headers) };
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
    rejectUnknown(body, ["id", "transport", "package", "version", "integrity", "bin", "url", "env", "headers", "limits"]);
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
    rejectUnknown(body, ["transport", "package", "version", "integrity", "bin", "url", "env", "headers", "limits"]);
    if (body["transport"] !== undefined && body["transport"] !== current.transport) {
      throw new McpApiError(400, "transport_fixed", "A server's transport cannot change; remove it and add it again.");
    }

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
    const other = current.transport === "http" ? "env" : "headers";
    if (body[other] !== undefined) throw new McpApiError(400, "unknown_field", `${other} does not apply to a ${current.transport} server.`);
    if (body[field] !== undefined) {
      const existing = new Map(Object.entries(current.transport === "http" ? current.headers : current.env));
      const merged = this.#references(id, body[field], field, existing, plan, true);
      raw[field] = Object.fromEntries(merged);
    }
    const config = validate(id, raw);

    this.#commit(id, plan, () => {
      const servers = { ...(read.config.mcpServers ?? {}), [id]: config };
      writeConfig(this.#options.configPath, { ...read.config, mcpServers: servers });
    });
    return this.#viewOf(id);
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
   * Installs, starts, lists and stops the server, and answers what it offers.
   *
   * The answer is 200 whether or not the server could be reached: `ok: false`
   * carries a code and a safe message, because "this package would not start"
   * is the result of a test, not a failure of the request. Testing never writes
   * `panel.json`: the observed integrity comes back for the owner to pin with an
   * explicit edit, so a pin is always something a person agreed to.
   */
  async #test(id: string): Promise<unknown> {
    const config = readConfig(this.#options.configPath).mcpServers?.[id];
    if (config === undefined) throw new McpApiError(404, "unknown_server", `There is no MCP server "${id}".`);
    if (config.transport !== "stdio") {
      return { ok: false, error: { code: "not_supported", message: "Testing a remote (http) server is not supported yet." } };
    }
    const rootDir = this.#options.mcpServersDir;
    if (rootDir === undefined) {
      throw new McpApiError(501, "no_data_dir", "Set PONTIX_DATA_DIR (or PONTIX_MCP_SERVERS_DIR) so the panel has somewhere to install the server.");
    }
    if (this.#testing.has(id)) throw new McpApiError(409, "test_in_progress", `"${id}" is already being tested.`);
    this.#testing.add(id);
    try {
      const store = this.#options.secrets;
      return await testStdioServer(
        { id, config, rootDir, resolveSecret: secretResolver(id, (name) => store?.get(mcpSecretModule(id), name)) },
        this.#options.testDeps ?? (await defaultDeps()),
        { ...DEFAULT_TEST_LIMITS, ...this.#options.testLimits },
      );
    } finally {
      this.#testing.delete(id);
    }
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
      if (raw === null) {
        if (!editing) throw new McpApiError(400, `bad_${field}`, `${field}.${name} cannot be cleared on a new server.`);
        result.delete(name);
        if (previous !== undefined && "secret" in previous) plan.forget.add(name);
        continue;
      }
      const entry = readEntry(field, name, raw);
      if ("value" in entry) {
        result.set(name, { value: entry.value });
        // A name that held a secret and now holds a plain value must not leave the secret behind.
        if (previous !== undefined && "secret" in previous) plan.forget.add(name);
        continue;
      }
      if (this.#options.secrets === undefined) {
        throw new McpApiError(501, "no_credential_store", "This panel has nowhere to keep a secret; set PONTIX_SECRET_KEY.");
      }
      plan.set.set(name, entry.secretValue);
      result.set(name, { secret: mcpSecretKey(id, name), ...(entry.prefix === undefined ? {} : { prefix: entry.prefix }) });
    }
    return result;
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
