import type { McpTestOutcome, TestedTool } from "../mcp-server-test.js";
import { askedFields, type CatalogEntry } from "./mcp-catalog.js";

/**
 * What the MCP servers pane reads and writes: the shapes `/api/mcp-servers`
 * answers with, and the page-side state built from them.
 *
 * Types only (plus the pure rules below), so nothing here reaches the server's
 * modules at run time: `verbatimModuleSyntax` erases the import above.
 */

export type { McpTestOutcome, TestedTool };

/** One env var or header as the list reports it: a literal, or whether a secret is stored. Never a secret value. */
export type McpRef =
  | { readonly kind: "value"; readonly value: string }
  | { readonly kind: "secret"; readonly set: boolean; readonly prefix?: string };

/** What `pontix serve` last said about a server. */
export interface McpLive {
  readonly state: string;
  readonly problem?: string;
  readonly listing?: string;
  readonly tools: readonly string[];
  readonly toolCount: number;
  readonly needsConsent: readonly string[];
  /** Why the server is unavailable, as a code: `sign_in_required` when an OAuth server has no usable sign-in. */
  readonly problemCode?: string;
}

/** How a remote server signs in with OAuth, as the list reports it. The client secret is only whether one is stored. */
export interface McpOAuthView {
  readonly scope?: string;
  readonly clientId?: string;
  readonly clientSecret: { readonly kind: "secret"; readonly set: boolean };
  readonly signedIn: boolean;
}

export interface McpServerView {
  readonly id: string;
  readonly enabled: boolean;
  readonly transport: "stdio" | "http";
  readonly tools: Readonly<Record<string, boolean>>;
  readonly writeConsent?: Readonly<Record<string, { readonly confirmedAt: string; readonly annotations: Readonly<Record<string, unknown>>; readonly fingerprint?: string }>>;
  readonly status?: McpLive;
  readonly package?: string;
  readonly version?: string;
  readonly integrity?: string;
  readonly bin?: string;
  readonly env?: Readonly<Record<string, McpRef>>;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, McpRef>>;
  readonly oauth?: McpOAuthView;
}

export interface McpListAnswer {
  readonly canStore: boolean;
  readonly runtime: { readonly reported: boolean; readonly running?: boolean };
  readonly servers: readonly McpServerView[];
  /** Entries of panel.json that did not validate, with the reason. */
  readonly invalid: readonly { readonly id: string; readonly reason: string }[];
}

/** What `GET /api/mcp-servers/:id/test` answers. */
export type McpTestAnswer =
  | { readonly state: "running"; readonly runId: string }
  | ({ readonly state: "done"; readonly runId: string } & McpTestOutcome);

// -- The form -------------------------------------------------------------------

/** What the server's rules say about an id and a version; restated so the form can say so before sending. */
export const SERVER_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
export const BIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** An RFC 9110 header field name, as the server's rule reads it. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** What the secret store can hold as a name, once a header's hyphens are read as underscores. */
const HEADER_SECRET_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Headers the transport or the protocol own; the server refuses them too. */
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

/** The header OAuth sends itself, so a typed one would fight it. */
const OAUTH_HEADER = "authorization";

/** The name a header's secret is stored under: the header's name with `-` read as `_` (`X-Api-Key` is `X_Api_Key`). */
export function headerSecretName(header: string): string {
  return header.replaceAll("-", "_");
}

/**
 * Why a remote server's address is not acceptable, as a key of the `mcp`
 * strings, or undefined when it is. The server's own rules, said before sending:
 * https (or http to this machine), no sign-in in the address, no query or fragment.
 */
export function urlProblem(value: string): "errUrl" | "errUrlSecret" | "errUrlQuery" | "errUrlScheme" | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "errUrl";
  }
  if (url.username !== "" || url.password !== "") return "errUrlSecret";
  if (url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) return "errUrlQuery";
  if (url.protocol === "https:") return undefined;
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  return url.protocol === "http:" && loopback ? undefined : "errUrlScheme";
}

export interface McpEnvRow {
  /** Identifies the row across redraws; the name can be edited. */
  readonly key: number;
  name: string;
  /** What a new or replaced value is. */
  kind: "value" | "secret";
  /** What was typed. Never filled from the server for a secret. */
  value: string;
  /** What this name is in the saved server, or null for a row added here. */
  readonly existing: "value" | "secret" | null;
  /** For an existing secret: whether the store holds it. */
  readonly secretSet: boolean;
  /** For an existing secret: leave it, type a new one, or remove it. For a value row, `clear` removes it. */
  action: "keep" | "replace" | "clear";
  /** Headers only: text put before a secret's value, such as `Bearer `. Empty for none. */
  prefix: string;
}

export interface McpForm {
  readonly mode: "add" | "edit";
  /** Where the server runs: fixed when editing. */
  transport: "stdio" | "http";
  id: string;
  /** The address of a remote server. */
  url: string;
  /** What a remote server is sent with every request. Rows share their keys with `env`. */
  headers: McpEnvRow[];
  /** How a remote server authenticates: the headers above, or an OAuth sign-in (the headers stay available). */
  auth: "headers" | "oauth";
  /** OAuth: the scopes to ask for, empty for the service's default. */
  oauthScope: string;
  /** OAuth: a client ID the service gave, empty to register Pontix automatically. */
  oauthClientId: string;
  /** OAuth: what was typed for the client secret. Never filled from the server. */
  oauthSecret: string;
  /** OAuth: for a saved secret, leave it, type a new one, or remove it. Without a saved one, `replace` is the empty box. */
  oauthSecretAction: "keep" | "replace" | "clear";
  package: string;
  version: string;
  bin: string;
  env: McpEnvRow[];
  /** The owner's acknowledgement: that a package is third-party code that will run here, or that a remote vendor is sent the AI's calls. */
  ack: boolean;
  /** Field errors by field, each a key of the `mcp` strings. */
  errors: Record<string, string>;
  /** What the panel's API refused with, shown at the top of the form. */
  refusal: { readonly code: string; readonly message: string } | null;
  saving: boolean;
  readonly original: McpServerView | null;
  nextKey: number;
  /** The catalog entry this form adds, or null for the custom form. Its package, version and integrity are the entry's, never typed. */
  readonly catalog: CatalogEntry | null;
  /** What was typed for each of the entry's fields, by variable name. Empty for the custom form. */
  values: Record<string, string>;
}

export function newForm(): McpForm {
  return { mode: "add", transport: "stdio", id: "", url: "", headers: [], auth: "headers", oauthScope: "", oauthClientId: "", oauthSecret: "", oauthSecretAction: "replace", package: "", version: "", bin: "", env: [], ack: false, errors: {}, refusal: null, saving: false, original: null, nextKey: 1, catalog: null, values: {} };
}

/** The short form for a catalog entry: the name and the defaults are filled in, nothing else is. */
export function catalogForm(entry: CatalogEntry): McpForm {
  const values = Object.fromEntries(askedFields(entry).map((field) => [field.name, field.default ?? ""]));
  if (entry.transport === "http") {
    const oauth = entry.oauth === undefined ? {} : { auth: "oauth" as const, oauthScope: entry.oauth.scope ?? "" };
    return { ...newForm(), transport: "http", id: entry.id, url: entry.url, catalog: entry, values, ...oauth };
  }
  return { ...newForm(), id: entry.id, package: entry.package, version: entry.version, catalog: entry, values };
}

function rowsOf(refs: Readonly<Record<string, McpRef>> | undefined, from: number): McpEnvRow[] {
  return Object.entries(refs ?? {}).map(([name, ref], index) => ({
    key: from + index,
    name,
    kind: ref.kind,
    value: ref.kind === "value" ? ref.value : "",
    existing: ref.kind,
    secretSet: ref.kind === "secret" && ref.set,
    action: "keep",
    prefix: ref.kind === "secret" ? (ref.prefix ?? "") : "",
  }));
}

export function editForm(server: McpServerView): McpForm {
  const env = rowsOf(server.env, 1);
  const headers = rowsOf(server.headers, env.length + 1);
  return {
    mode: "edit",
    transport: server.transport,
    id: server.id,
    url: server.url ?? "",
    headers,
    auth: server.oauth === undefined ? "headers" : "oauth",
    oauthScope: server.oauth?.scope ?? "",
    oauthClientId: server.oauth?.clientId ?? "",
    oauthSecret: "",
    oauthSecretAction: server.oauth?.clientSecret.set === true ? "keep" : "replace",
    package: server.package ?? "",
    version: server.version ?? "",
    bin: server.bin ?? "",
    env,
    ack: false,
    errors: {},
    refusal: null,
    saving: false,
    original: server,
    nextKey: env.length + headers.length + 1,
    catalog: null,
    values: {},
  };
}

export function newRow(form: McpForm): McpEnvRow {
  const row: McpEnvRow = { key: form.nextKey, name: "", kind: "value", value: "", existing: null, secretSet: false, action: "replace", prefix: "" };
  form.nextKey += 1;
  return row;
}

/** Whether saving would run different code than is saved now: a new package server, or another package or version. A remote server runs none here. */
export function runsNewCode(form: McpForm): boolean {
  if (form.transport === "http") return false;
  return form.mode === "add" || form.package.trim() !== form.original?.package || form.version.trim() !== form.original?.version;
}

/** Whether the owner must acknowledge before saving: new code to run here, or a remote vendor that is not the saved one. */
export function needsAck(form: McpForm): boolean {
  if (form.transport === "http") return form.mode === "add" || form.url.trim() !== form.original?.url;
  return runsNewCode(form);
}

/** The rows of the list this form edits: the headers of a remote server, else the variables. */
export function rowsOfForm(form: McpForm): McpEnvRow[] {
  return form.transport === "http" ? form.headers : form.env;
}

/** The rows that will be sent: a row without a name is a blank the owner never filled. */
function activeRows(rows: readonly McpEnvRow[]): McpEnvRow[] {
  return rows.filter((row) => row.existing !== null || row.name.trim() !== "");
}

/** Whether the row will hold a secret once saved. */
function endsAsSecret(row: McpEnvRow): boolean {
  return row.existing === "secret" && row.action !== "replace" ? true : row.kind === "secret";
}

/** The header rows' errors: a name that is a token, not Pontix's own, not repeated, and for a secret one the store can hold. */
function headerErrors(form: McpForm, errors: Record<string, string>): void {
  const seen = new Set<string>();
  const stored = new Map<string, number>();
  for (const row of activeRows(form.headers)) {
    const field = `env:${row.key}`;
    const name = row.name.trim();
    if (row.action === "clear") continue;
    const lower = name.toLowerCase();
    if (!HEADER_NAME.test(name)) errors[field] = "errHeaderName";
    else if (RESERVED_HEADERS.has(lower)) errors[field] = "errHeaderReserved";
    else if (seen.has(lower)) errors[field] = "errHeaderDuplicate";
    else if (endsAsSecret(row) && !HEADER_SECRET_NAME.test(headerSecretName(name))) errors[field] = "errHeaderSecretName";
    else if (endsAsSecret(row) && stored.has(headerSecretName(name))) errors[field] = "errHeaderSecretShared";
    else if (row.action === "replace" && row.kind === "secret" && row.value === "") errors[field] = "errEnvSecret";
    seen.add(lower);
    if (endsAsSecret(row)) stored.set(headerSecretName(name), row.key);
  }
}

/** Field errors, keyed by field (`id`, `package`, `version`, `bin`, `ack`, `env:<key>`); empty when the form can be sent. */
export function validateForm(form: McpForm): Record<string, string> {
  const errors: Record<string, string> = {};
  if (form.mode === "add" && !SERVER_ID.test(form.id.trim())) errors["id"] = "errId";
  if (form.catalog !== null) {
    // The package, version, integrity and address are the entry's and were checked with the catalog; only what the owner types is.
    for (const field of askedFields(form.catalog)) {
      if (field.required && (form.values[field.name] ?? "").trim() === "") errors[`cat:${field.name}`] = "errRequired";
    }
    if (!form.ack) errors["ack"] = form.transport === "http" ? "errAckRemote" : "errAck";
    return errors;
  }
  if (form.transport === "http") {
    const problem = urlProblem(form.url.trim());
    if (problem !== undefined) errors["url"] = problem;
    if (needsAck(form) && !form.ack) errors["ack"] = "errAckRemote";
    headerErrors(form, errors);
    if (form.auth === "oauth") {
      for (const row of activeRows(form.headers)) {
        // Core refuses it too: with OAuth, Pontix sends the Authorization header itself.
        if (row.action !== "clear" && row.name.trim().toLowerCase() === OAUTH_HEADER) errors[`env:${row.key}`] = "errHeaderOauth";
      }
      if (form.oauthSecretAction === "replace" && form.oauthSecret.trim() === "" && form.original?.oauth?.clientSecret.set === true) errors["oauthSecret"] = "errEnvSecret";
    }
    return errors;
  }
  if (!PACKAGE_NAME.test(form.package.trim())) errors["package"] = "errPackage";
  if (!EXACT_VERSION.test(form.version.trim())) errors["version"] = "errVersion";
  if (form.bin.trim() !== "" && !BIN_NAME.test(form.bin.trim())) errors["bin"] = "errBin";
  if (runsNewCode(form) && !form.ack) errors["ack"] = "errAck";
  const seen = new Set<string>();
  for (const row of activeRows(form.env)) {
    const field = `env:${row.key}`;
    const name = row.name.trim();
    if (row.action === "clear") continue;
    if (!ENV_NAME.test(name)) errors[field] = "errEnvName";
    else if (seen.has(name)) errors[field] = "errEnvDuplicate";
    else if (row.action === "replace" && row.kind === "secret" && row.value === "") errors[field] = "errEnvSecret";
    seen.add(name);
  }
  return errors;
}

type EnvBody = Record<string, { value: string } | { secretValue: string; prefix?: string } | null>;

/** What a typed row sends: a header's prefix goes with its secret, and only when there is one. */
function entryOf(row: McpEnvRow, headers: boolean): { value: string } | { secretValue: string; prefix?: string } {
  if (row.kind !== "secret") return { value: row.value };
  return { secretValue: row.value, ...(headers && row.prefix !== "" ? { prefix: row.prefix } : {}) };
}

/** The body of `POST /api/mcp-servers`. */
export function addBody(form: McpForm): Record<string, unknown> {
  if (form.catalog !== null) return catalogBody(form, form.catalog);
  if (form.transport === "http") {
    const headers: EnvBody = {};
    for (const row of activeRows(form.headers)) {
      if (row.action !== "clear") headers[row.name.trim()] = entryOf(row, true);
    }
    return { id: form.id.trim(), transport: "http", url: form.url.trim(), ...(Object.keys(headers).length === 0 ? {} : { headers }), ...(form.auth === "oauth" ? { oauth: oauthAddBody(form) } : {}) };
  }
  const env: EnvBody = {};
  for (const row of activeRows(form.env)) {
    if (row.action === "clear") continue;
    env[row.name.trim()] = entryOf(row, false);
  }
  return {
    id: form.id.trim(),
    transport: "stdio",
    package: form.package.trim(),
    version: form.version.trim(),
    ...(form.bin.trim() === "" ? {} : { bin: form.bin.trim() }),
    ...(Object.keys(env).length === 0 ? {} : { env }),
  };
}

/** The `oauth` object of a new server: only what was typed, so an empty one asks Pontix to register itself. */
function oauthAddBody(form: McpForm): Record<string, unknown> {
  const scope = form.oauthScope.trim();
  const clientId = form.oauthClientId.trim();
  const secret = form.oauthSecret.trim();
  return {
    ...(scope === "" ? {} : { scope }),
    ...(clientId === "" ? {} : { clientId }),
    ...(secret === "" || form.oauthSecretAction !== "replace" ? {} : { clientSecret: { secretValue: secret } }),
  };
}

/**
 * What differs in an edit's OAuth settings. Switching it off sends `null`; a field the edit leaves
 * out is kept by the server, `null` clears it, and a new secret replaces the stored one.
 */
function oauthEditBody(form: McpForm, saved: McpOAuthView | undefined): Record<string, unknown> | null | undefined {
  if (form.auth === "headers") return saved === undefined ? undefined : null;
  if (saved === undefined) return oauthAddBody(form);
  const change: Record<string, unknown> = {};
  for (const [key, typed, before] of [
    ["scope", form.oauthScope.trim(), saved.scope ?? ""],
    ["clientId", form.oauthClientId.trim(), saved.clientId ?? ""],
  ] as const) {
    if (typed !== before) change[key] = typed === "" ? null : typed;
  }
  if (form.oauthSecretAction === "clear") change["clientSecret"] = null;
  else if (form.oauthSecretAction === "replace" && form.oauthSecret.trim() !== "") change["clientSecret"] = { secretValue: form.oauthSecret.trim() };
  return Object.keys(change).length === 0 ? undefined : change;
}

/**
 * A token pasted with the prefix the entry adds anyway (`Bearer ghp_…`) would be
 * sent as `Bearer Bearer ghp_…` and only fail later, at Test connection, as a
 * refused credential. So a leading copy of the prefix, in any case, is dropped.
 */
function withoutPrefix(value: string, prefix: string | undefined): string {
  const bare = prefix?.trim();
  if (bare === undefined || bare === "") return value;
  return value.toLowerCase().startsWith(`${bare.toLowerCase()} `) ? value.slice(bare.length).trim() : value;
}

/**
 * The same `POST /api/mcp-servers` body for a catalog entry: the package, exact
 * version and integrity come from the entry, the env from the typed fields. An
 * empty optional field is left out; a secret goes as `secretValue`.
 */
export function catalogBody(form: McpForm, entry: CatalogEntry): Record<string, unknown> {
  if (entry.transport === "http") {
    const headers: EnvBody = {};
    for (const header of entry.headers) {
      if (header.kind === "value") {
        headers[header.name] = { value: header.value ?? "" };
        continue;
      }
      const typed = withoutPrefix((form.values[header.name] ?? "").trim(), header.prefix);
      if (typed !== "") headers[header.name] = { secretValue: typed, ...(header.prefix === undefined || header.prefix === "" ? {} : { prefix: header.prefix }) };
    }
    return {
      id: form.id.trim(),
      transport: "http",
      url: entry.url,
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      // A sign-in entry asks for nothing secret: the owner signs in from the server's card afterwards.
      ...(entry.oauth === undefined ? {} : { oauth: entry.oauth.scope === undefined ? {} : { scope: entry.oauth.scope } }),
    };
  }
  const env: EnvBody = {};
  for (const field of entry.env) {
    const value = (form.values[field.name] ?? "").trim();
    if (value === "") continue;
    env[field.name] = field.kind === "secret" ? { secretValue: value } : { value };
  }
  return {
    id: form.id.trim(),
    transport: "stdio",
    package: entry.package,
    version: entry.version,
    integrity: entry.integrity,
    ...(entry.bin === undefined ? {} : { bin: entry.bin }),
    ...(Object.keys(env).length === 0 ? {} : { env }),
  };
}

/**
 * The body of `PUT /api/mcp-servers/:id`: only what is different. An existing
 * secret that is left alone is not sent at all (the server keeps what it has);
 * `null` removes a name and its secret.
 */
export function editBody(form: McpForm): Record<string, unknown> {
  const original = form.original;
  const body: Record<string, unknown> = {};
  if (form.transport === "http") {
    if (form.url.trim() !== original?.url) body["url"] = form.url.trim();
    const headers = changedRows(form.headers, original?.headers, true);
    if (Object.keys(headers).length > 0) body["headers"] = headers;
    const oauth = oauthEditBody(form, original?.oauth);
    if (oauth !== undefined) body["oauth"] = oauth;
    return body;
  }
  if (form.package.trim() !== original?.package) body["package"] = form.package.trim();
  if (form.version.trim() !== original?.version) body["version"] = form.version.trim();
  if (form.bin.trim() !== (original?.bin ?? "")) body["bin"] = form.bin.trim() === "" ? null : form.bin.trim();
  const env = changedRows(form.env, original?.env, false);
  if (Object.keys(env).length > 0) body["env"] = env;
  return body;
}

/** What differs in a list of variables or headers: a new or changed entry as itself, a removed one as `null`, an untouched one not at all. */
function changedRows(rows: readonly McpEnvRow[], saved: Readonly<Record<string, McpRef>> | undefined, headers: boolean): EnvBody {
  const out: EnvBody = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (row.existing === null) {
      if (name === "" || row.action === "clear") continue;
      out[name] = entryOf(row, headers);
      continue;
    }
    if (row.action === "clear") out[row.name] = null;
    else if (row.existing === "value") {
      const before = saved?.[row.name];
      // A literal that was not touched is not sent; one that became a secret is.
      if (row.kind === "secret") out[row.name] = entryOf(row, headers);
      else if (before?.kind !== "value" || before.value !== row.value) out[row.name] = { value: row.value };
    } else if (row.action === "replace") out[row.name] = entryOf(row, headers);
  }
  return out;
}

// -- The tool picker ---------------------------------------------------------------

export interface McpPicker {
  readonly tools: readonly TestedTool[];
  /** What each tool was when the test was read: whether Pontix serves it now. */
  readonly initial: Record<string, boolean>;
  readonly selected: Record<string, boolean>;
  /** Consents given in this picker and not yet saved, by tool: what the owner was shown. */
  readonly consents: Record<string, { readonly fingerprint: string; readonly annotations: Readonly<Record<string, unknown>> }>;
  query: string;
  readOnlyOnly: boolean;
  /** Keys of the groups the owner has open, kept so a redraw does not close them. */
  openGroups: Set<string>;
  saving: boolean;
  /** Why the last save did not go through. `retest` means the test the owner confirmed is out of date. */
  failure: { readonly kind: "retest" | "refused"; readonly message: string } | null;
}

export function newPicker(tools: readonly TestedTool[]): McpPicker {
  const initial = Object.fromEntries(tools.map((tool) => [tool.name, tool.enabled]));
  return { tools, initial, selected: { ...initial }, consents: {}, query: "", readOnlyOnly: false, openGroups: new Set(), saving: false, failure: null };
}

/** A tool that may write and whose stored consent does not cover it as listed now. */
export function needsConfirmation(tool: TestedTool): boolean {
  return tool.access === "writes" && !tool.consented;
}

/** Tools whose choice differs from what is saved, or that carry a new consent: what a save sends. */
export function changedTools(picker: McpPicker): string[] {
  return picker.tools
    .filter((tool) => picker.selected[tool.name] !== picker.initial[tool.name] || picker.consents[tool.name] !== undefined)
    .map((tool) => tool.name);
}

/** The tools the search and the read-only filter leave in. The match is on text the upstream wrote, compared as text only. */
export function visibleTools(picker: McpPicker): readonly TestedTool[] {
  const query = picker.query.trim().toLowerCase();
  return picker.tools.filter((tool) => {
    if (picker.readOnlyOnly && tool.access !== "read-only") return false;
    if (query === "") return true;
    return [tool.name, tool.title ?? "", tool.description ?? ""].some((text) => text.toLowerCase().includes(query));
  });
}

/** The key of the group for tools whose name has no prefix. No real prefix is empty, so it cannot collide. */
export const OTHER_GROUP = "";

export interface ToolGroup {
  /** The name up to its first `-`, or `OTHER_GROUP`. */
  readonly key: string;
  readonly tools: readonly TestedTool[];
}

export function groupKeyOf(name: string): string {
  const dash = name.indexOf("-");
  return dash <= 0 ? OTHER_GROUP : name.slice(0, dash);
}

/** Tools grouped by name prefix: groups alphabetical by key (ignoring case), "Other" last, tools in their given order. */
export function toolGroups(tools: readonly TestedTool[]): ToolGroup[] {
  const byKey = new Map<string, TestedTool[]>();
  for (const tool of tools) {
    const key = groupKeyOf(tool.name);
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [tool]);
    else list.push(tool);
  }
  return [...byKey.entries()]
    .sort(([a], [b]) => (a === OTHER_GROUP ? 1 : b === OTHER_GROUP ? -1 : a.localeCompare(b, "en")))
    .map(([key, list]) => ({ key, tools: list }));
}

/** How many of a group's tools are on in the picker, and how many it has. */
export function groupCount(picker: McpPicker, group: ToolGroup): { readonly on: number; readonly total: number } {
  return { on: group.tools.filter((tool) => picker.selected[tool.name] === true).length, total: group.tools.length };
}

/** The whole picker: tools on, tools listed, and how many of the ones on may write. */
export function pickerSummary(picker: McpPicker): { readonly on: number; readonly total: number; readonly writes: number } {
  const on = picker.tools.filter((tool) => picker.selected[tool.name] === true);
  return { on: on.length, total: picker.tools.length, writes: on.filter((tool) => tool.access === "writes").length };
}

// An HTTP call such as `POST /application.create`: an upper-case verb and a path. Prose like "Delete repository" stays.
const HTTP_LINE = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*\s*$/;

/** The description without lines that only restate the HTTP call (`GET /x`). Empty when nothing else is left. */
export function descriptionText(tool: TestedTool): string {
  if (tool.description === undefined) return "";
  return tool.description
    .split("\n")
    .filter((line) => !HTTP_LINE.test(line))
    .join("\n")
    .trim();
}

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The title, unless it is only the name written differently (`application-one` / `Application One`). */
export function titleText(tool: TestedTool): string {
  if (tool.title === undefined || tool.title.trim() === "") return "";
  return letters(tool.title) === letters(tool.name) ? "" : tool.title;
}

/** The body of `PUT /api/mcp-servers/:id/tools`. */
export function toolsBody(picker: McpPicker): Record<string, unknown> {
  const names = changedTools(picker);
  const consent = Object.fromEntries(names.filter((name) => picker.selected[name] === true && picker.consents[name] !== undefined).map((name) => [name, picker.consents[name]]));
  return {
    tools: Object.fromEntries(names.map((name) => [name, picker.selected[name] === true])),
    ...(Object.keys(consent).length === 0 ? {} : { consent }),
  };
}

// -- The pane ------------------------------------------------------------------

export interface McpTestState {
  readonly phase: "running" | "done" | "stopped" | "failed";
  readonly runId?: string;
  readonly outcome?: McpTestOutcome;
  /** For `failed`: the panel's code for why the test could not even start. */
  readonly code?: string;
  readonly pinning: boolean;
}

export type McpDialog =
  | { readonly kind: "consent"; readonly id: string; readonly tool: string }
  | { readonly kind: "remove"; readonly id: string; readonly invalid: boolean };

export interface McpPane {
  list: McpListAnswer | null;
  failed: boolean;
  form: McpForm | null;
  tests: Record<string, McpTestState>;
  pickers: Record<string, McpPicker>;
  dialog: McpDialog | null;
  /** The catalog chip that is pressed; null is "All". Narrows the catalog only, never the installed servers. */
  category: string | null;
  /** What the catalog's search box holds. Narrows the catalog only, like the chips. */
  query: string;
  /** Servers whose switch is being changed. */
  busy: readonly string[];
  /** Installed cards whose detail area (edit form, test result, tool picker) is folded away. The state behind it is kept. */
  collapsed: readonly string[];
}

/**
 * Whether a catalog entry is already installed, judged by what the server
 * connects to and not by its id (the owner may have renamed it): a package
 * entry matches a server running the same package at any version, a remote
 * entry one with the same URL once both are normalised (host case, default
 * port, a trailing slash).
 */
/** Two URLs naming the same endpoint: parsed, with a trailing slash on the path ignored. */
function sameUrl(a: string | undefined, b: string): boolean {
  const key = (url: string): string | null => {
    try {
      const parsed = new URL(url);
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
    } catch {
      return null;
    }
  };
  const left = a === undefined ? null : key(a);
  return left !== null && left === key(b);
}

export function catalogInstalled(entry: CatalogEntry, servers: readonly McpServerView[]): boolean {
  if (entry.transport === "http") return servers.some((server) => server.transport === "http" && sameUrl(server.url, entry.url));
  return servers.some((server) => server.transport === "stdio" && server.package === entry.package);
}

export function emptyPane(): McpPane {
  return { list: null, failed: false, form: null, tests: {}, pickers: {}, dialog: null, category: null, query: "", busy: [], collapsed: [] };
}
