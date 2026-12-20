import { createHash } from "node:crypto";
import { MODULE_ID } from "./third-party-consent.js";

/**
 * Configuration of the external MCP servers Pontix connects to as a client
 * (issue #176). It lives in `panel.json` under `mcpServers`, so the control
 * panel writes it and `pontix serve` reads it through this one parser.
 *
 * Non-secret by construction: a credential appears only as a *reference*
 * (`{ secret: "mcp.<serverId>.<name>" }`) into the `SecretStore`, never as a
 * value. Nothing in this module ever receives or returns a secret value.
 */

/** An env var or header the operator typed in the clear (a URL, a region). */
export interface McpPlainValue {
  readonly value: string;
}

/** An env var whose value comes from the `SecretStore`. */
export interface McpEnvSecret {
  readonly secret: string;
}

/** A header whose value comes from the `SecretStore`, with an optional literal prefix (`Bearer `). */
export interface McpHeaderSecret {
  readonly secret: string;
  readonly prefix?: string;
}

export interface McpLimits {
  readonly callTimeoutMs?: number;
  readonly maxResultBytes?: number;
  readonly requestsPerMinute?: number;
}

/**
 * The owner's confirmation for one write tool, with the upstream's annotations
 * as they were at that moment, so a later change can invalidate the consent.
 */
export interface McpWriteConsent {
  readonly confirmedAt: string;
  readonly annotations: Readonly<Record<string, unknown>>;
  /**
   * `toolFingerprint` of the tool as the owner confirmed it. Absent in an entry
   * written before fingerprints existed; such an entry never counts as consent,
   * because nothing says what the owner actually read.
   */
  readonly fingerprint?: string;
}

/**
 * A stable hash of what the owner read when confirming a write tool: its title,
 * input schema, annotations and description. The runtime recomputes it from
 * the tool as currently listed, and consent holds only while the two match.
 *
 * The title is in too, top-level and inside the annotations (`annotations.title`,
 * which the annotations already carry): the model is shown it as well.
 *
 * The description is in on purpose. It is text the model is shown and acts on,
 * so it is the injection surface: a tool whose behaviour is unchanged but whose
 * description now says something else is not the tool that was confirmed.
 * Object key order does not matter (the upstream may reorder keys between
 * versions without changing anything); array order does, as it is meaning in
 * a schema (`required`, `enum`, `anyOf`).
 *
 * The panel (EXT-7) must call this same function when recording a consent.
 */
export function toolFingerprint(tool: {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly inputSchema: unknown;
  readonly annotations?: unknown;
}): string {
  const canonical = canonicalJson({
    title: tool.title ?? null,
    description: tool.description ?? null,
    inputSchema: tool.inputSchema ?? null,
    annotations: tool.annotations ?? null,
  });
  return `sha256-${createHash("sha256").update(canonical).digest("hex")}`;
}

/** JSON with object keys sorted at every depth, so equal values give equal text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

interface McpServerCommon {
  /** Off until the owner turns it on; a new server never starts by itself. */
  readonly enabled: boolean;
  /** Upstream tool name to whether it is exposed. A tool absent from the map falls back to the read-only default. */
  readonly tools: Readonly<Record<string, boolean>>;
  readonly limits?: McpLimits;
  /** Keyed by upstream tool name. */
  readonly writeConsent?: Readonly<Record<string, McpWriteConsent>>;
}

export interface McpStdioServerConfig extends McpServerCommon {
  readonly transport: "stdio";
  readonly package: string;
  /** Exact semver. Never a range or a tag: the owner's tool choices are only valid for these bytes. */
  readonly version: string;
  /** The registry's `sha512-...` hash, recorded at install and checked on every one after. */
  readonly integrity?: string;
  /** Which of the package's bins to run, when it ships more than one. */
  readonly bin?: string;
  readonly env: Readonly<Record<string, McpPlainValue | McpEnvSecret>>;
}

/**
 * Marks an http server as one that signs in with OAuth. Everything here is
 * non-secret except `clientSecret`, which is a reference like any other.
 *
 * The tokens and the registered client are never in the config: they live in the
 * store under the reserved names below, written by the panel (sign-in) and the
 * runtime (refresh).
 */
export interface McpOAuthConfig {
  /** Space-separated scope tokens to request. Absent: the server's own default. */
  readonly scope?: string;
  /** A pre-registered public client id, for a server that offers no dynamic registration. */
  readonly clientId?: string;
  /** The secret of that pre-registered client, when it has one. */
  readonly clientSecret?: McpEnvSecret;
}

export interface McpHttpServerConfig extends McpServerCommon {
  readonly transport: "http";
  readonly url: string;
  readonly headers: Readonly<Record<string, McpPlainValue | McpHeaderSecret>>;
  /**
   * Present when the server signs in with OAuth: the runtime connects with the
   * tokens the panel stored under `mcp.<id>.oauth_tokens` and refreshes them.
   * Without a stored sign-in the server is `sign_in_required`.
   */
  readonly oauth?: McpOAuthConfig;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface McpServerError {
  readonly id: string;
  readonly reason: string;
}

export interface ParsedMcpServers {
  readonly servers: Readonly<Record<string, McpServerConfig>>;
  readonly errors: readonly McpServerError[];
}

/** Thrown by `validateMcpServer`; the message is safe to show the owner. */
export class McpServerConfigError extends Error {
  constructor(
    readonly id: string,
    readonly reason: string,
  ) {
    super(`MCP server "${id}": ${reason}`);
    this.name = "McpServerConfigError";
  }
}

/** `pontix` is the name of Pontix's own MCP server; a proxied server may not shadow it. */
const RESERVED_IDS: ReadonlySet<string> = new Set(["pontix"]);

/** What follows `mcp.<serverId>.` in a secret key. */
export const MCP_SECRET_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * What the `SecretStore` can hold as a field (its own `FIELD` rule): a letter,
 * then letters, digits and underscores. A header's secret name must fit it, or
 * the secret could be written nowhere and the launch would say "not set" forever.
 */
export const MCP_HEADER_SECRET_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * Headers the transport or the protocol own. A value from the config would
 * either break the request or fight the session the SDK negotiates.
 */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "content-type",
  "accept",
  "connection",
  "transfer-encoding",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
]);

// Secret names a server reserves for its OAuth sign-in. A header secret may not
// use them: they hold what the sign-in produced, not something the owner typed.

/** The tokens, as JSON. Written by the panel at sign-in and by the runtime on refresh. */
export const MCP_OAUTH_TOKENS = "oauth_tokens";
/** The client registered through dynamic registration, as JSON. */
export const MCP_OAUTH_CLIENT = "oauth_client";
/** The secret of a pre-registered client, when the owner supplied one. */
export const MCP_OAUTH_CLIENT_SECRET = "oauth_client_secret";
export const MCP_OAUTH_SECRET_NAMES: readonly string[] = [MCP_OAUTH_TOKENS, MCP_OAUTH_CLIENT, MCP_OAUTH_CLIENT_SECRET];

/** One OAuth scope token (RFC 6749 section 3.3): printable ASCII without space, quote or backslash. */
const SCOPE_TOKEN = "[\\x21\\x23-\\x5B\\x5D-\\x7E]+";
const OAUTH_SCOPE = new RegExp(`^${SCOPE_TOKEN}(?: ${SCOPE_TOKEN})*$`);
const OAUTH_CLIENT_ID = /^[\x21-\x7E]{1,512}$/;
const OAUTH_KEYS: ReadonlySet<string> = new Set(["scope", "clientId", "clientSecret"]);

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** An RFC 9110 header field name: a token. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** Scoped or not, lowercase as the registry requires. */
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
/** A bin name is a file name in the package's `bin` map, never a path. */
const BIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * Exactly `MAJOR.MINOR.PATCH` with optional prerelease and build. No leading
 * `v`, no `^`/`~`, no `x`/`*` wildcards, no ranges and no tags such as `latest`.
 */
const EXACT_SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const LIMIT_BOUNDS = {
  callTimeoutMs: 600_000,
  maxResultBytes: 16 * 1024 * 1024,
  requestsPerMinute: 10_000,
} as const;

/** The `SecretStore` key for a server's secret. The only place the namespace is spelled. */
export function mcpSecretKey(serverId: string, name: string): string {
  return `mcp.${serverId}.${name}`;
}

/** The store keys a server owns for OAuth, whether or not its config writes them down. */
export function mcpOAuthSecretKeys(serverId: string): string[] {
  return MCP_OAUTH_SECRET_NAMES.map((name) => mcpSecretKey(serverId, name));
}

/**
 * Every store key this server owns: the secrets its env or headers reference,
 * plus the OAuth ones when it signs in with OAuth. Removing the server forgets
 * all of them (the panel forgets the whole `mcpSecretModule`).
 */
export function mcpServerSecretKeys(serverId: string, config: McpServerConfig): string[] {
  const keys = new Set<string>();
  for (const entry of Object.values(config.transport === "http" ? config.headers : config.env)) {
    if ("secret" in entry) keys.add(entry.secret);
  }
  if (config.transport === "http" && config.oauth !== undefined) {
    for (const key of mcpOAuthSecretKeys(serverId)) keys.add(key);
  }
  return [...keys];
}

/**
 * The inverse of `mcpSecretKey`: the secret's name when `key` is one of this
 * server's own (`mcp.<serverId>.<name>`), else undefined. Another server's key,
 * or a name the store would not hold, is not this server's secret. The one place
 * a reference is read back, so what the panel reports as set and what the
 * runtime launches with cannot disagree.
 */
export function mcpSecretName(serverId: string, key: string): string | undefined {
  const head = mcpSecretKey(serverId, "");
  if (!key.startsWith(head)) return undefined;
  const name = key.slice(head.length);
  return MCP_SECRET_NAME.test(name) ? name : undefined;
}

/**
 * The `SecretStore` module an external server's secrets live under, for
 * `store.get(mcpSecretModule(id), name)` and `store.set(...)`: `mcp.<serverId>`
 * with the secret's name as the field. Not the bare server id, which could be
 * a connector's module. The panel API (EXT-7) must write to this same place.
 */
export function mcpSecretModule(serverId: string): string {
  return `mcp.${serverId}`;
}

/** Whether `id` is already used by a connector. The caller passes the ids it knows. */
export function collidesWithConnector(id: string, connectorIds: Iterable<string>): boolean {
  for (const connectorId of connectorIds) if (connectorId === id) return true;
  return false;
}

/**
 * The servers a `panel.json` value holds. Never throws: the file is writable by
 * whoever holds the volume, so one malformed entry is dropped and reported and
 * the rest still load. Unknown fields inside an entry are dropped.
 */
export function parseMcpServers(raw: unknown): ParsedMcpServers {
  const servers: Record<string, McpServerConfig> = {};
  const errors: McpServerError[] = [];
  if (raw === undefined) return { servers, errors };
  if (!isRecord(raw)) return { servers, errors: [{ id: "mcpServers", reason: "must be an object" }] };
  for (const [id, entry] of Object.entries(raw)) {
    try {
      put(servers, id, validateMcpServer(id, entry));
    } catch (error) {
      errors.push({ id, reason: error instanceof McpServerConfigError ? error.reason : "could not be read" });
    }
  }
  return { servers, errors };
}

/** Strict form for the panel API: returns the cleaned config or throws `McpServerConfigError`. */
export function validateMcpServer(id: string, raw: unknown): McpServerConfig {
  const fail = (reason: string): never => {
    throw new McpServerConfigError(id, reason);
  };
  if (!MODULE_ID.test(id)) fail("id must be lowercase letters, digits and dashes, starting with a letter (40 at most)");
  if (RESERVED_IDS.has(id)) fail(`"${id}" is reserved`);
  if (!isRecord(raw)) return fail("must be an object");

  const enabled = raw["enabled"] ?? false;
  if (typeof enabled !== "boolean") fail("enabled must be true or false");
  const common = {
    enabled: enabled as boolean,
    tools: readTools(raw["tools"], fail),
    ...readLimits(raw["limits"], fail),
    ...readWriteConsent(raw["writeConsent"], fail),
  };

  if (raw["transport"] === "stdio") {
    const pkg = raw["package"];
    if (typeof pkg !== "string" || pkg.length > 214 || !NPM_PACKAGE.test(pkg)) fail("package must be an npm package name");
    const version = raw["version"];
    if (typeof version !== "string" || !EXACT_SEMVER.test(version)) {
      fail("version must be an exact semver such as 1.2.3, not a range or a tag");
    }
    const integrity = raw["integrity"];
    if (integrity !== undefined && (typeof integrity !== "string" || !integrity.startsWith("sha512-"))) {
      fail("integrity must be a sha512- hash");
    }
    const bin = raw["bin"];
    if (bin !== undefined && (typeof bin !== "string" || !BIN_NAME.test(bin))) fail("bin must be a plain bin name");
    return {
      transport: "stdio",
      package: pkg as string,
      version: version as string,
      ...(integrity === undefined ? {} : { integrity: integrity as string }),
      ...(bin === undefined ? {} : { bin: bin as string }),
      env: readReferences(id, raw["env"], "env", ENV_NAME, false, fail) as McpStdioServerConfig["env"],
      ...common,
    };
  }

  if (raw["transport"] === "http") {
    const url = raw["url"];
    if (typeof url !== "string") return fail("url must be a string");
    const problem = urlProblem(url);
    if (problem !== undefined) fail(problem);
    const headers = readReferences(id, raw["headers"], "headers", HEADER_NAME, true, fail) as McpHttpServerConfig["headers"];
    const oauth = readOAuth(id, raw["oauth"], fail);
    if (oauth !== undefined && Object.keys(headers).some((name) => name.toLowerCase() === "authorization")) {
      fail("headers.Authorization cannot be declared when oauth is set: the token comes from the sign-in");
    }
    return {
      transport: "http",
      url,
      headers,
      ...(oauth === undefined ? {} : { oauth }),
      ...common,
    };
  }
  return fail('transport must be "stdio" or "http"');
}

type Fail = (reason: string) => never;

/** `https`, or `http` only to loopback. Private ranges are allowed on purpose: Dokploy lives on one. */
function urlProblem(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "url is not a valid URL";
  }
  // A credential in the URL would land in panel.json in the clear.
  if (url.username !== "" || url.password !== "") return "url must not carry a username or password";
  // Same reason: put a token in a header, where it can be a secret.
  if (url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) {
    return "url must not carry a query string or a fragment; put a token in a header instead";
  }
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:") return isLoopback(url.hostname) ? undefined : "http is allowed only to localhost; use https";
  return "url must be https";
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function readOAuth(serverId: string, value: unknown, fail: Fail): McpOAuthConfig | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return fail("oauth must be an object");
  for (const key of Object.keys(value)) if (!OAUTH_KEYS.has(key)) fail(`oauth.${key} is not a known field`);
  const { scope, clientId, clientSecret } = value;
  if (scope !== undefined && (typeof scope !== "string" || scope.length > 1024 || !OAUTH_SCOPE.test(scope))) {
    fail("oauth.scope must be space-separated scope tokens: printable characters, no quotes or backslashes");
  }
  if (clientId !== undefined && (typeof clientId !== "string" || !OAUTH_CLIENT_ID.test(clientId))) {
    fail("oauth.clientId must be 1 to 512 printable characters without spaces");
  }
  let secret: McpEnvSecret | undefined;
  if (clientSecret !== undefined) {
    const wanted = mcpSecretKey(serverId, MCP_OAUTH_CLIENT_SECRET);
    if (!isRecord(clientSecret) || Object.keys(clientSecret).some((key) => key !== "secret") || clientSecret["secret"] !== wanted) {
      fail(`oauth.clientSecret must be { "secret": "${wanted}" }`);
    }
    secret = { secret: wanted };
  }
  return {
    ...(scope === undefined ? {} : { scope: scope as string }),
    ...(clientId === undefined ? {} : { clientId: clientId as string }),
    ...(secret === undefined ? {} : { clientSecret: secret }),
  };
}

function readTools(value: unknown, fail: Fail): Record<string, boolean> {
  const tools: Record<string, boolean> = {};
  if (value === undefined) return tools;
  if (!isRecord(value)) return fail("tools must be an object");
  for (const [name, on] of Object.entries(value)) {
    if (typeof on !== "boolean") fail(`tools.${name} must be true or false`);
    put(tools, name, on as boolean);
  }
  return tools;
}

function readLimits(value: unknown, fail: Fail): { limits?: McpLimits } {
  if (value === undefined) return {};
  if (!isRecord(value)) return fail("limits must be an object");
  const limits: { -readonly [K in keyof McpLimits]: McpLimits[K] } = {};
  for (const key of Object.keys(LIMIT_BOUNDS) as (keyof typeof LIMIT_BOUNDS)[]) {
    const limit = value[key];
    if (limit === undefined) continue;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LIMIT_BOUNDS[key]) {
      fail(`limits.${key} must be a whole number from 1 to ${LIMIT_BOUNDS[key]}`);
    }
    limits[key] = limit as number;
  }
  return Object.keys(limits).length === 0 ? {} : { limits };
}

function readWriteConsent(value: unknown, fail: Fail): { writeConsent?: Record<string, McpWriteConsent> } {
  if (value === undefined) return {};
  if (!isRecord(value)) return fail("writeConsent must be an object");
  const consent: Record<string, McpWriteConsent> = {};
  for (const [tool, entry] of Object.entries(value)) {
    if (!isRecord(entry)) return fail(`writeConsent.${tool} must be an object`);
    const confirmedAt = entry["confirmedAt"];
    if (typeof confirmedAt !== "string" || Number.isNaN(Date.parse(confirmedAt))) {
      fail(`writeConsent.${tool}.confirmedAt must be a date`);
    }
    if (!isRecord(entry["annotations"])) fail(`writeConsent.${tool}.annotations must be an object`);
    const fingerprint = entry["fingerprint"];
    if (fingerprint !== undefined && typeof fingerprint !== "string") fail(`writeConsent.${tool}.fingerprint must be a string`);
    put(consent, tool, {
      confirmedAt: confirmedAt as string,
      annotations: { ...(entry["annotations"] as Record<string, unknown>) },
      ...(fingerprint === undefined ? {} : { fingerprint: fingerprint as string }),
    });
  }
  return Object.keys(consent).length === 0 ? {} : { writeConsent: consent };
}

/**
 * Env vars or headers: each a literal `{ value }` or a `{ secret }` reference
 * into this server's own namespace. Never both, and never another server's key.
 */
function readReferences(
  serverId: string,
  value: unknown,
  field: "env" | "headers",
  nameRule: RegExp,
  allowPrefix: boolean,
  fail: Fail,
): Record<string, McpPlainValue | McpHeaderSecret> {
  const out: Record<string, McpPlainValue | McpHeaderSecret> = {};
  if (value === undefined) return out;
  if (!isRecord(value)) return fail(`${field} must be an object`);
  for (const [name, entry] of Object.entries(value)) {
    if (!nameRule.test(name)) fail(`${field}.${name} is not a valid name`);
    if (field === "headers" && RESERVED_HEADERS.has(name.toLowerCase())) {
      fail(`headers.${name} is set by Pontix and cannot be declared`);
    }
    if (!isRecord(entry)) return fail(`${field}.${name} must be an object`);
    const hasValue = "value" in entry;
    const hasSecret = "secret" in entry;
    if (hasValue === hasSecret) return fail(`${field}.${name} must have either value or secret`);
    if (hasValue) {
      if (typeof entry["value"] !== "string") fail(`${field}.${name}.value must be a string`);
      put(out, name, { value: entry["value"] as string });
      continue;
    }
    const secret = entry["secret"];
    const prefix = entry["prefix"];
    if (typeof secret !== "string" || !isOwnSecretKey(serverId, secret)) {
      fail(`${field}.${name}.secret must be ${mcpSecretKey(serverId, "<name>")}`);
    }
    // Headers only: stdio env secrets keep the wider rule they were stored under.
    if (field === "headers" && MCP_OAUTH_SECRET_NAMES.includes(mcpSecretName(serverId, secret as string) ?? "")) {
      fail(`${field}.${name}.secret name is reserved for OAuth sign-in`);
    }
    if (field === "headers" && !MCP_HEADER_SECRET_NAME.test(mcpSecretName(serverId, secret as string) ?? "")) {
      fail(`${field}.${name}.secret name must start with a letter and use only letters, digits and underscores`);
    }
    if (allowPrefix && prefix !== undefined && typeof prefix !== "string") fail(`${field}.${name}.prefix must be a string`);
    put(out, name, {
      secret: secret as string,
      ...(allowPrefix && typeof prefix === "string" ? { prefix } : {}),
    });
  }
  return out;
}

function isOwnSecretKey(serverId: string, key: string): boolean {
  return mcpSecretName(serverId, key) !== undefined;
}

/** Assigns without ever hitting the `__proto__` setter: these keys come from a file anyone can edit. */
function put<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
