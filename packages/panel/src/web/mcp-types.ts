import type { McpTestOutcome, TestedTool } from "../mcp-server-test.js";
import type { CatalogEntry } from "./mcp-catalog.js";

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
const BIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
}

export interface McpForm {
  readonly mode: "add" | "edit";
  id: string;
  package: string;
  version: string;
  bin: string;
  env: McpEnvRow[];
  /** The owner's acknowledgement that this installs and runs third-party code. */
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
  return { mode: "add", id: "", package: "", version: "", bin: "", env: [], ack: false, errors: {}, refusal: null, saving: false, original: null, nextKey: 1, catalog: null, values: {} };
}

/** The short form for a catalog entry: the name and the defaults are filled in, nothing else is. */
export function catalogForm(entry: CatalogEntry): McpForm {
  return {
    ...newForm(),
    id: entry.id,
    package: entry.package,
    version: entry.version,
    catalog: entry,
    values: Object.fromEntries(entry.env.map((field) => [field.name, field.default ?? ""])),
  };
}

export function editForm(server: McpServerView): McpForm {
  const env: McpEnvRow[] = Object.entries(server.env ?? {}).map(([name, ref], index) => ({
    key: index + 1,
    name,
    kind: ref.kind,
    value: ref.kind === "value" ? ref.value : "",
    existing: ref.kind,
    secretSet: ref.kind === "secret" && ref.set,
    action: "keep",
  }));
  return {
    mode: "edit",
    id: server.id,
    package: server.package ?? "",
    version: server.version ?? "",
    bin: server.bin ?? "",
    env,
    ack: false,
    errors: {},
    refusal: null,
    saving: false,
    original: server,
    nextKey: env.length + 1,
    catalog: null,
    values: {},
  };
}

export function newRow(form: McpForm): McpEnvRow {
  const row: McpEnvRow = { key: form.nextKey, name: "", kind: "value", value: "", existing: null, secretSet: false, action: "replace" };
  form.nextKey += 1;
  return row;
}

/** Whether saving would run different code than is saved now: a new server, or another package or version. */
export function runsNewCode(form: McpForm): boolean {
  return form.mode === "add" || form.package.trim() !== form.original?.package || form.version.trim() !== form.original?.version;
}

/** The rows that will be sent: a row without a name is a blank the owner never filled. */
function activeRows(form: McpForm): McpEnvRow[] {
  return form.env.filter((row) => row.existing !== null || row.name.trim() !== "");
}

/** Field errors, keyed by field (`id`, `package`, `version`, `bin`, `ack`, `env:<key>`); empty when the form can be sent. */
export function validateForm(form: McpForm): Record<string, string> {
  const errors: Record<string, string> = {};
  if (form.mode === "add" && !SERVER_ID.test(form.id.trim())) errors["id"] = "errId";
  if (form.catalog !== null) {
    // The package, version and integrity are the entry's and were checked with the catalog; only what the owner types is.
    for (const field of form.catalog.env) {
      if (field.required && (form.values[field.name] ?? "").trim() === "") errors[`cat:${field.name}`] = "errRequired";
    }
    if (!form.ack) errors["ack"] = "errAck";
    return errors;
  }
  if (!PACKAGE_NAME.test(form.package.trim())) errors["package"] = "errPackage";
  if (!EXACT_VERSION.test(form.version.trim())) errors["version"] = "errVersion";
  if (form.bin.trim() !== "" && !BIN_NAME.test(form.bin.trim())) errors["bin"] = "errBin";
  if (runsNewCode(form) && !form.ack) errors["ack"] = "errAck";
  const seen = new Set<string>();
  for (const row of activeRows(form)) {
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

type EnvBody = Record<string, { value: string } | { secretValue: string } | null>;

/** The body of `POST /api/mcp-servers`. */
export function addBody(form: McpForm): Record<string, unknown> {
  if (form.catalog !== null) return catalogBody(form, form.catalog);
  const env: EnvBody = {};
  for (const row of activeRows(form)) {
    if (row.action === "clear") continue;
    env[row.name.trim()] = row.kind === "secret" ? { secretValue: row.value } : { value: row.value };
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

/**
 * The same `POST /api/mcp-servers` body for a catalog entry: the package, exact
 * version and integrity come from the entry, the env from the typed fields. An
 * empty optional field is left out; a secret goes as `secretValue`.
 */
export function catalogBody(form: McpForm, entry: CatalogEntry): Record<string, unknown> {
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
  if (form.package.trim() !== original?.package) body["package"] = form.package.trim();
  if (form.version.trim() !== original?.version) body["version"] = form.version.trim();
  if (form.bin.trim() !== (original?.bin ?? "")) body["bin"] = form.bin.trim() === "" ? null : form.bin.trim();
  const env: EnvBody = {};
  for (const row of form.env) {
    const name = row.name.trim();
    if (row.existing === null) {
      if (name === "" || row.action === "clear") continue;
      env[name] = row.kind === "secret" ? { secretValue: row.value } : { value: row.value };
      continue;
    }
    if (row.action === "clear") env[row.name] = null;
    else if (row.existing === "value") {
      const before = original?.env?.[row.name];
      // A literal that was not touched is not sent; one that became a secret is.
      if (row.kind === "secret") env[row.name] = { secretValue: row.value };
      else if (before?.kind !== "value" || before.value !== row.value) env[row.name] = { value: row.value };
    } else if (row.action === "replace") env[row.name] = row.kind === "value" ? { value: row.value } : { secretValue: row.value };
  }
  if (Object.keys(env).length > 0) body["env"] = env;
  return body;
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
  /** Whether the "Add MCP server" chooser (catalog entries and Custom) is open. */
  chooser: boolean;
  form: McpForm | null;
  tests: Record<string, McpTestState>;
  pickers: Record<string, McpPicker>;
  dialog: McpDialog | null;
  /** Servers whose switch is being changed. */
  busy: readonly string[];
}

export function emptyPane(): McpPane {
  return { list: null, failed: false, chooser: false, form: null, tests: {}, pickers: {}, dialog: null, busy: [] };
}
