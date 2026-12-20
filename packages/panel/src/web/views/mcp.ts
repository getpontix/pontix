import { esc } from "../format.js";
import { activeCategory, categoryChips } from "./category-chips.js";
import { matchesQuery, searchBox } from "./catalog-search.js";
import { MCP_CATALOG, askedFields, type CatalogEntry, type CatalogEnvField } from "../mcp-catalog.js";
import { format as fmt, type Strings } from "../i18n.js";
import { refusalText, testFailureText } from "../mcp-controller.js";
import {
  catalogInstalled,
  descriptionText,
  groupCount,
  OTHER_GROUP,
  pickerSummary,
  titleText,
  toolGroups,
  needsConfirmation,
  needsAck,
  rowsOfForm,
  visibleTools,
  changedTools,
  type McpEnvRow,
  type McpForm,
  type McpPicker,
  type McpServerView,
  type McpTestState,
  type TestedTool,
} from "../mcp-types.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * The MCP servers pane: third-party servers whose tools Pontix passes on.
 *
 * Rendered to a string like every other pane. Everything an upstream server
 * wrote (a tool's name, title and description, a server's name and its problem
 * text) goes through `esc` and is only ever text: those words are an injection
 * surface, and nothing here puts them anywhere but between tags or inside a
 * quoted attribute. No secret value from the server is ever in this markup: a
 * saved secret shows only whether it is set. A password box holds only what the
 * owner typed in this tab, kept in the form state so a redraw does not erase it.
 */

const LAMPS: Readonly<Record<string, "live" | "bad" | "dark">> = { ready: "live", unavailable: "bad", starting: "dark", stopped: "dark" };

/** Whether an OAuth server has no sign-in to use: none yet, or the runtime says it was refused or has expired. */
function needsSignIn(server: McpServerView): boolean {
  return server.oauth !== undefined && (!server.oauth.signedIn || server.status?.problemCode === "sign_in_required");
}

/** How a server's state reads: from what `pontix serve` reported, else from whether it is switched on. */
function stateOf(t: Strings["mcp"], server: McpServerView): { label: string; lamp: "live" | "bad" | "dark" | "warn" } {
  // Nothing else matters until the owner signs in: the server cannot work without it.
  if (needsSignIn(server)) return { label: t.stateSignInRequired, lamp: "warn" };
  const live = server.status;
  if (live === undefined) return { label: server.enabled ? t.stateNotReported : t.stateOff, lamp: "dark" };
  const labels: Readonly<Record<string, string>> = { ready: t.stateReady, starting: t.stateStarting, unavailable: t.stateUnavailable, stopped: t.stateStopped };
  return { label: labels[live.state] ?? live.state, lamp: LAMPS[live.state] ?? "dark" };
}

function origin(server: McpServerView): string {
  return server.transport === "stdio" ? `${server.package ?? ""}@${server.version ?? ""}` : (server.url ?? "");
}

// -- Form -------------------------------------------------------------------------

function fieldError(t: Strings["mcp"], form: McpForm, field: string): string {
  const key = form.errors[field] as keyof Strings["mcp"] | undefined;
  return key === undefined ? "" : `<span class="ferr" role="alert" id="mcp-err-${esc(field)}">${esc(t[key])}</span>`;
}

/** The prefix box of a header's secret: free text, with `Bearer ` offered. Its trailing space matters, so nothing trims it. */
function prefixInput(t: Strings["mcp"], row: McpEnvRow): string {
  const k = row.key;
  return (
    `<label class="sr" for="mcp-env-prefix-${k}">${esc(t.hPrefix)}</label>` +
    `<input id="mcp-env-prefix-${k}" data-env-prefix="${k}" list="mcp-prefix-options" value="${esc(row.prefix)}" placeholder="${esc(t.hPrefixPlaceholder)}" autocomplete="off" spellcheck="false">`
  );
}

function envRow(t: Strings["mcp"], form: McpForm, row: McpEnvRow): string {
  const headers = form.transport === "http";
  const k = row.key;
  const err = fieldError(t, form, `env:${k}`);
  const described = err === "" ? "" : ` aria-invalid="true" aria-describedby="mcp-err-env:${k}"`;
  const removed = row.action === "clear";
  if (row.existing === null) {
    return (
      `<div class="envrow" data-env-row="${k}">` +
      `<label class="sr" for="mcp-env-name-${k}">${esc(t.envName)}</label>` +
      `<input id="mcp-env-name-${k}" data-env-name="${k}" value="${esc(row.name)}" placeholder="${headers ? "Authorization" : "API_KEY"}" autocomplete="off" spellcheck="false"${described}>` +
      `<label class="sr" for="mcp-env-kind-${k}">${esc(t.envKind)}</label>` +
      `<select id="mcp-env-kind-${k}" data-env-kind="${k}"><option value="value"${row.kind === "value" ? " selected" : ""}>${esc(t.envKindValue)}</option>` +
      `<option value="secret"${row.kind === "secret" ? " selected" : ""}>${esc(t.envKindSecret)}</option></select>` +
      `<label class="sr" for="mcp-env-value-${k}">${esc(t.envValue)}</label>` +
      `<input id="mcp-env-value-${k}" data-env-value="${k}" type="${row.kind === "secret" ? "password" : "text"}" ` +
      `${row.kind === "secret" ? 'autocomplete="new-password" ' : 'autocomplete="off" '}value="${esc(row.value)}"${described}>` +
      `${headers && row.kind === "secret" ? prefixInput(t, row) : ""}` +
      `<button type="button" class="quiet narrow" data-env-drop="${k}" aria-label="${esc(fmt(headers ? t.hRemoveAria : t.envRemoveAria, { a: row.name === "" ? t.envName : row.name }))}">${esc(t.envRemove)}</button>` +
      `${err}</div>`
    );
  }
  const name = `<code class="envname">${esc(row.name)}</code>`;
  if (removed) {
    return (
      `<div class="envrow" data-env-row="${k}">${name}<span class="faint">${esc(t.envWillRemove)}</span>` +
      `<button type="button" class="quiet narrow" data-env-keep="${k}">${esc(t.envUndo)}</button></div>`
    );
  }
  if (row.existing === "value") {
    return (
      `<div class="envrow" data-env-row="${k}">${name}` +
      `<label class="sr" for="mcp-env-value-${k}">${esc(fmt(t.envValueOf, { a: row.name }))}</label>` +
      `<input id="mcp-env-value-${k}" data-env-value="${k}" value="${esc(row.value)}" autocomplete="off"${described}>` +
      `<button type="button" class="quiet narrow" data-env-clear="${k}" aria-label="${esc(fmt(headers ? t.hRemoveAria : t.envRemoveAria, { a: row.name }))}">${esc(t.envRemove)}</button>${err}</div>`
    );
  }
  // A saved secret: whether it is set, and nothing else. Replace opens an empty password box.
  const status =
    `<span class="${row.secretSet ? "set" : "unset"}">${esc(row.secretSet ? t.envIsSet : t.envNotSet)}</span>` +
    (headers && row.action !== "replace" && row.prefix !== "" ? `<span class="faint">${esc(fmt(t.hPrefixIs, { a: row.prefix }))}</span>` : "");
  if (row.action === "replace") {
    return (
      `<div class="envrow" data-env-row="${k}">${name}${status}` +
      `<label class="sr" for="mcp-env-value-${k}">${esc(fmt(t.envNewSecretOf, { a: row.name }))}</label>` +
      `<input id="mcp-env-value-${k}" data-env-value="${k}" type="password" autocomplete="new-password" value="${esc(row.value)}"${described}>` +
      `${headers ? prefixInput(t, row) : ""}` +
      `<button type="button" class="quiet narrow" data-env-keep="${k}">${esc(t.cancel)}</button>${err}</div>`
    );
  }
  return (
    `<div class="envrow" data-env-row="${k}">${name}${status}` +
    `<button type="button" class="quiet narrow" data-env-replace="${k}" aria-label="${esc(fmt(t.envReplaceAria, { a: row.name }))}">${esc(t.envReplace)}</button>` +
    `<button type="button" class="quiet narrow" data-env-clear="${k}" aria-label="${esc(fmt(t.envClearAria, { a: row.name }))}">${esc(t.envClear)}</button></div>`
  );
}

/** One labelled text input of the custom form, with its inline error and hint. */
function textField(t: Strings["mcp"], form: McpForm, name: string, label: string, value: string, extra = "", hint = ""): string {
  return (
    `<div class="kv"><label class="k" for="mcp-f-${name}">${esc(label)}</label>` +
    `<input id="mcp-f-${name}" data-mcp-f="${name}" value="${esc(value)}" autocomplete="off" spellcheck="false"${extra}` +
    `${form.errors[name] === undefined ? "" : ` aria-invalid="true" aria-describedby="mcp-err-${name}"`}>` +
    `${fieldError(t, form, name)}${hint === "" ? "" : `<span class="hint inline">${esc(hint)}</span>`}</div>`
  );
}

/**
 * The acknowledgement and the checkbox that gives it; the catalog form uses it as is. A package is
 * code that runs here; a remote server runs none here, so what is acknowledged is the data it is sent.
 */
function ackMarkup(t: Strings["mcp"], form: McpForm): string {
  const remote = form.transport === "http";
  return (
    `<div class="note warn" role="note"><strong>${esc(remote ? t.remoteWarnTitle : t.codeWarnTitle)}</strong> ${esc(remote ? t.remoteWarn : t.codeWarn)}</div>` +
    `<label class="check"><input type="checkbox" data-mcp-ack${form.ack ? " checked" : ""}` +
    `${form.errors["ack"] === undefined ? "" : ' aria-invalid="true" aria-describedby="mcp-err-ack"'}> ${esc(remote ? t.remoteAckLabel : t.ackLabel)}</label>` +
    fieldError(t, form, "ack")
  );
}

function formButtons(t: Strings["mcp"], form: McpForm): string {
  return (
    `<div class="macts"><button type="submit" class="primary narrow" data-mcp-save${form.saving ? " disabled" : ""}>${esc(form.saving ? t.saving : t.save)}</button>` +
    `<button type="button" class="quiet narrow" data-mcp-cancel>${esc(t.cancel)}</button></div>`
  );
}

/** The client secret of an OAuth sign-in: whether one is saved, with Replace and Remove, or an empty password box. */
function oauthSecretMarkup(t: Strings["mcp"], form: McpForm): string {
  const saved = form.original?.oauth?.clientSecret.set === true;
  const label = `<span class="k" id="mcp-oauth-secret-label">${esc(t.fOauthSecret)}</span>`;
  const button = (action: string, text: string) => `<button type="button" class="quiet narrow" data-oauth-secret="${action}">${esc(text)}</button>`;
  if (saved && form.oauthSecretAction === "keep") {
    return `<div class="kv">${label}<div class="envrow"><span class="set">${esc(t.envIsSet)}</span>${button("replace", t.envReplace)}${button("clear", t.envClear)}</div></div>`;
  }
  if (saved && form.oauthSecretAction === "clear") {
    return `<div class="kv">${label}<div class="envrow"><span class="faint">${esc(t.envWillRemove)}</span>${button("keep", t.envUndo)}</div></div>`;
  }
  const invalid = form.errors["oauthSecret"] === undefined ? "" : ' aria-invalid="true" aria-describedby="mcp-err-oauthSecret"';
  return (
    `<div class="kv"><label class="k" for="mcp-f-oauthSecret">${esc(t.fOauthSecret)} <span class="faint">${esc(t.catOptional)}</span></label>` +
    `<input id="mcp-f-oauthSecret" data-mcp-f="oauthSecret" type="password" autocomplete="new-password" spellcheck="false" value="${esc(form.oauthSecret)}"${invalid}>` +
    `${saved ? button("keep", t.cancel) : ""}${fieldError(t, form, "oauthSecret")}<span class="hint inline">${esc(t.fOauthSecretHint)}</span></div>`
  );
}

/** How a remote server authenticates: its headers, or a sign-in with OAuth (the headers stay available either way). */
function authMarkup(t: Strings["mcp"], form: McpForm): string {
  const radio = (value: "headers" | "oauth", label: string) =>
    `<label class="check"><input type="radio" name="mcp-auth" data-mcp-auth="${value}" value="${value}"${form.auth === value ? " checked" : ""}> ${esc(label)}</label>`;
  return (
    `<div class="kv"><span class="k" id="mcp-auth-label">${esc(t.fAuth)}</span>` +
    `<div role="radiogroup" aria-labelledby="mcp-auth-label" class="transports">${radio("headers", t.authHeaders)}${radio("oauth", t.authOauth)}</div></div>` +
    (form.auth === "oauth"
      ? `<p class="hint">${esc(t.authOauthHint)}</p>` +
        textField(t, form, "oauthScope", t.fOauthScope, form.oauthScope, "", t.fOauthScopeHint) +
        textField(t, form, "oauthClientId", t.fOauthClientId, form.oauthClientId, "", t.fOauthClientIdHint) +
        oauthSecretMarkup(t, form)
      : "")
  );
}

function formMarkup(state: AppState, form: McpForm): string {
  if (form.catalog !== null) return catalogFormMarkup(state, form, form.catalog);
  const t = stringsFor(state).mcp;
  const add = form.mode === "add";
  const remote = form.transport === "http";
  const field = (name: string, label: string, value: string, extra = "", hint = "") => textField(t, form, name, label, value, extra, hint);
  const rows = rowsOfForm(form).map((row) => envRow(t, form, row)).join("");
  const ack = needsAck(form) ? ackMarkup(t, form) : "";
  // A saved server's transport is fixed: the radios only show it.
  const radio = (value: "stdio" | "http", label: string) =>
    `<label class="check"><input type="radio" name="mcp-transport" data-mcp-transport="${value}" value="${value}"${form.transport === value ? " checked" : ""}${add ? "" : " disabled"}> ${esc(label)}</label>`;
  const settings = remote
    ? field("url", t.fUrl, form.url, ' placeholder="https://mcp.example.com/mcp"', t.fUrlHint) +
      authMarkup(t, form) +
      `<fieldset class="envset"><legend>${esc(t.fHeaders)}</legend><p class="hint inline">${esc(t.fHeadersHint)}</p>${rows === "" ? `<p class="hint inline">${esc(t.hNone)}</p>` : rows}` +
      `<datalist id="mcp-prefix-options"><option value="Bearer "></option></datalist>` +
      `<button type="button" class="quiet narrow" data-env-add>${esc(t.hAdd)}</button></fieldset>` +
      (add ? "" : `<p class="hint">${esc(t.urlChangeNote)}</p>`)
    : field("package", t.fPackage, form.package, ' placeholder="@scope/package"', t.fPackageHint) +
      field("version", t.fVersion, form.version, ' placeholder="1.2.3"', t.fVersionHint) +
      field("bin", t.fBin, form.bin, "", t.fBinHint) +
      `<fieldset class="envset"><legend>${esc(t.fEnv)}</legend><p class="hint inline">${esc(t.fEnvHint)}</p>${rows === "" ? `<p class="hint inline">${esc(t.envNone)}</p>` : rows}` +
      `<button type="button" class="quiet narrow" data-env-add>${esc(t.envAdd)}</button></fieldset>` +
      (add ? "" : `<p class="hint">${esc(t.versionChangeNote)}</p>`);
  return (
    `<form class="mform" data-mcp-form="${add ? "add" : esc(form.id)}" novalidate aria-label="${esc(add ? t.formAddTitle : fmt(t.formEditTitle, { a: form.id }))}">` +
    `<h2>${esc(add ? t.formAddTitle : fmt(t.formEditTitle, { a: form.id }))}</h2>` +
    (form.refusal === null ? "" : `<p class="note" role="alert">${esc(form.refusal.message)}</p>`) +
    (add ? field("id", t.fId, form.id, ' maxlength="40"', t.fIdHint) : "") +
    `<div class="kv"><span class="k" id="mcp-transport-label">${esc(t.fTransport)}</span>` +
    `<div role="radiogroup" aria-labelledby="mcp-transport-label" class="transports">` +
    radio("stdio", t.transportStdio) +
    radio("http", t.transportHttp) +
    `</div></div>` +
    `<p class="hint">${esc(remote ? t.fTransportHintRemote : t.fTransportHint)}</p>` +
    settings +
    ack +
    formButtons(t, form) +
    `</form>`
  );
}

// -- Catalog ------------------------------------------------------------------------

/** One field of a catalog entry: label, input (hidden characters for a secret), hint and error, all tied together. */
function catalogField(state: AppState, form: McpForm, field: CatalogEnvField): string {
  const t = stringsFor(state).mcp;
  const name = field.name;
  const locale = state.locale;
  const error = form.errors[`cat:${name}`] === undefined ? "" : fieldError(t, form, `cat:${name}`);
  const invalid = error === "" ? "" : ` aria-invalid="true" aria-describedby="mcp-hint-${esc(name)} mcp-err-cat:${esc(name)}"`;
  const described = error === "" ? ` aria-describedby="mcp-hint-${esc(name)}"` : invalid;
  const secret = field.kind === "secret";
  return (
    `<div class="kv" data-cat-field="${esc(name)}"><label class="k" for="mcp-cat-${esc(name)}">${esc(field.label[locale])}` +
    `${field.required ? "" : ` <span class="faint">${esc(t.catOptional)}</span>`}</label>` +
    (field.options === undefined
      ? `<input id="mcp-cat-${esc(name)}" data-mcp-cat="${esc(name)}" type="${secret ? "password" : "text"}" ` +
        `${secret ? 'autocomplete="new-password"' : 'autocomplete="off"'} spellcheck="false" value="${esc(form.values[name] ?? "")}"` +
        `${field.placeholder === undefined ? "" : ` placeholder="${esc(field.placeholder)}"`}` +
        `${field.required ? ' required aria-required="true"' : ""}${described}>`
      : catalogSelect(form, field, locale, described)) +
    `${error}<span class="hint inline" id="mcp-hint-${esc(name)}">${esc(field.hint[locale])}</span></div>`
  );
}

/** A closed-list field as a dropdown, the current value selected. */
function catalogSelect(form: McpForm, field: CatalogEnvField, locale: AppState["locale"], described: string): string {
  const current = form.values[field.name] ?? "";
  const options = (field.options ?? [])
    .map((option) => `<option value="${esc(option.value)}"${option.value === current ? " selected" : ""}>${esc(option.label[locale])}</option>`)
    .join("");
  return `<select id="mcp-cat-${esc(field.name)}" data-mcp-cat="${esc(field.name)}"${field.required ? ' required aria-required="true"' : ""}${described}>${options}</select>`;
}

/** The short form for a catalog entry: a name, the entry's fields and the acknowledgement. */
function catalogFormMarkup(state: AppState, form: McpForm, entry: CatalogEntry): string {
  const t = stringsFor(state).mcp;
  const title = fmt(t.catFormTitle, { a: entry.title });
  return (
    `<form class="mform" data-mcp-form="add" data-mcp-catalog="${esc(entry.id)}" novalidate aria-label="${esc(title)}">` +
    `<h2>${esc(title)}</h2>` +
    `<p class="hint">${esc(entry.description[state.locale])}</p>` +
    (form.refusal === null ? "" : `<p class="note" role="alert">${esc(form.refusal.message)}</p>`) +
    textField(t, form, "id", t.fId, form.id, ' maxlength="40"', t.fIdHint) +
    askedFields(entry).map((field) => catalogField(state, form, field)).join("") +
    (entry.transport === "http" && entry.oauth !== undefined ? `<p class="hint">${esc(fmt(t.catOauthHint, { a: entry.title }))}</p>` : "") +
    ackMarkup(t, form) +
    formButtons(t, form) +
    `</form>`
  );
}

/** A remote entry's address without the scheme, for its card: host and path. */
function entryAddress(url: string): string {
  const parsed = new URL(url);
  return `${parsed.host}${parsed.pathname}`;
}

/** Id of the part that a keystroke redraws; the search box above it never is. */
export const MCP_CATALOG_RESULTS_ID = "mcp-catalog-results";

/** What a person would type to find an entry: its name, what it says it does, its id and what it runs (package, or address when remote). */
function entryFields(entry: CatalogEntry, locale: AppState["locale"]): string[] {
  return [entry.title, entry.description[locale], entry.id, entry.transport === "http" ? entry.url : entry.package];
}

/** The catalog: a search box, the chips and one card per entry, then Custom. */
function catalogMarkup(state: AppState): string {
  const t = stringsFor(state).mcp;
  return (
    `<section class="mchooser" aria-label="${esc(t.chooserTitle)}"><h2>${esc(t.chooserTitle)}</h2><p class="hint">${esc(t.chooserHint)}</p>` +
    searchBox("mcp-catalog-search", t.catalogSearch, t.catalogSearchPlaceholder, state.mcp.query) +
    `<div id="${MCP_CATALOG_RESULTS_ID}">${mcpCatalogResults(state)}</div></section>`
  );
}

/**
 * The chips, the cards and Custom: all that a keystroke or a chip press changes.
 *
 * An entry already installed is marked "Added" and can still be picked again, for a
 * second instance (another host, another key). The search and the chips narrow the
 * entries only; Custom stays so a server can always be added by hand, and the
 * installed servers above are never filtered.
 */
export function mcpCatalogResults(state: AppState): string {
  const t = stringsFor(state).mcp;
  const servers = state.mcp.list?.servers ?? [];
  const searched = MCP_CATALOG.filter((entry) => matchesQuery(entryFields(entry, state.locale), state.mcp.query));
  const active = activeCategory(MCP_CATALOG.map((entry) => entry.category), state.mcp.category);
  const shown = searched.filter((entry) => active === null || entry.category === active);
  const cards = shown.map(
    (entry) =>
      `<article class="mcard mentry" data-mcp-entry="${esc(entry.id)}"><div class="mhead"><div class="mtitle"><span class="id">${esc(entry.title)}</span> ` +
      `<code class="mpkg">${esc(entry.transport === "http" ? entryAddress(entry.url) : `${entry.package}@${entry.version}`)}</code></div>` +
      (catalogInstalled(entry, servers) ? `<span class="madded" data-mcp-added="${esc(entry.id)}">${esc(t.catalogAdded)}</span>` : "") +
      `</div>` +
      `<p class="tdesc">${esc(entry.description[state.locale])}</p>` +
      `<div class="macts"><button type="button" class="primary narrow" data-mcp-pick="${esc(entry.id)}" aria-label="${esc(fmt(t.chooserPickAria, { a: entry.title }))}">${esc(t.chooserPick)}</button>` +
      `<a class="mlink" href="${esc(entry.source)}" target="_blank" rel="noopener noreferrer">${esc(t.chooserSource)}</a></div></article>`,
  ).join("");
  return (
    categoryChips(
      MCP_CATALOG.map((entry) => entry.category),
      searched.map((entry) => entry.category),
      active,
      stringsFor(state),
      "data-mcp-cat-filter",
    ) +
    (shown.length === 0 ? `<p class="hint" data-mcp-empty role="status">${esc(t.catalogNoMatch)}</p>` : cards) +
    `<article class="mcard mentry" data-mcp-entry-custom><div class="mhead"><div class="mtitle"><span class="id">${esc(t.chooserCustom)}</span></div></div>` +
    `<p class="tdesc">${esc(t.chooserCustomWhy)}</p>` +
    `<div class="macts"><button type="button" class="quiet narrow" data-mcp-custom>${esc(t.chooserCustomOpen)}</button></div></article>`
  );
}

// -- Test and tool picker ------------------------------------------------------------

function badges(t: Strings["mcp"], tool: TestedTool): string {
  return (
    `<span class="pill ${tool.access === "read-only" ? "live" : "warnpill"}">${esc(tool.access === "read-only" ? t.badgeRead : t.badgeWrites)}</span>` +
    (tool.destructive ? `<span class="pill badpill">${esc(t.badgeDestructive)}</span>` : "")
  );
}

/** One tool's row: name and badges, then a title or description only when it says more than the name. */
export function pickerRow(t: Strings["mcp"], id: string, picker: McpPicker, tool: TestedTool): string {
  const checked = picker.selected[tool.name] === true;
  const stale = needsConfirmation(tool) && checked && picker.consents[tool.name] === undefined;
  const key = `mcp-tool-${id}-${tool.name}`;
  const title = titleText(tool);
  const description = descriptionText(tool);
  return (
    `<li class="trow" data-tool-row="${esc(tool.name)}">` +
    `<input type="checkbox" id="${esc(key)}" data-tool="${esc(tool.name)}"${checked ? " checked" : ""} aria-label="${esc(fmt(t.toolAria, { a: tool.name }))}">` +
    `<div class="tbody"><label for="${esc(key)}"><span class="tname">${esc(tool.name)}</span>` +
    `${title === "" ? "" : ` <span class="ttitle">${esc(title)}</span>`}</label> ${badges(t, tool)}` +
    (description === "" ? "" : `<p class="tdesc">${esc(description)}</p>`) +
    (stale
      ? `<p class="note">${esc(t.rowNeedsConfirm)} <button type="button" class="quiet narrow" data-tool-confirm="${esc(tool.name)}">${esc(t.rowConfirm)}</button></p>`
      : "") +
    `</div></li>`
  );
}

/**
 * The groups of tools that survive the search and the filter, each a `<details>`.
 * A group with nothing left is not drawn. Its counts and its two actions are
 * about the whole group, not about what the search leaves in.
 */
export function pickerRows(state: AppState, id: string): string {
  const t = stringsFor(state).mcp;
  const picker = state.mcp.pickers[id];
  if (picker === undefined) return "";
  const shown = new Set(visibleTools(picker).map((tool) => tool.name));
  if (shown.size === 0) return `<p class="empty">${esc(t.pickerEmpty)}</p>`;
  const searching = picker.query.trim() !== "";
  return toolGroups(picker.tools)
    .filter((group) => group.tools.some((tool) => shown.has(tool.name)))
    .map((group) => {
      const name = group.key === OTHER_GROUP ? t.groupOther : group.key;
      const { on, total } = groupCount(picker, group);
      const open = searching || picker.openGroups.has(group.key);
      return (
        `<details class="tgroup" data-group="${esc(group.key)}"${open ? " open" : ""}>` +
        `<summary><span class="gname">${esc(name)}</span> <span class="gcount">${esc(fmt(t.groupCount, { a: on, b: total }))}</span></summary>` +
        `<div class="gacts">` +
        `<button type="button" class="quiet narrow" data-group-on="${esc(group.key)}"${picker.saving ? " disabled" : ""} aria-label="${esc(fmt(t.groupOnAria, { a: name }))}">${esc(t.groupOn)}</button>` +
        `<button type="button" class="quiet narrow" data-group-off="${esc(group.key)}"${picker.saving ? " disabled" : ""} aria-label="${esc(fmt(t.groupOffAria, { a: name }))}">${esc(t.groupOff)}</button></div>` +
        `<ul class="tlist">${group.tools.filter((tool) => shown.has(tool.name)).map((tool) => pickerRow(t, id, picker, tool)).join("")}</ul>` +
        `</details>`
      );
    })
    .join("");
}

function pickerMarkup(t: Strings["mcp"], state: AppState, id: string, picker: McpPicker): string {
  const changed = changedTools(picker).length;
  const summary = pickerSummary(picker);
  return (
    `<section class="picker" aria-label="${esc(t.pickerTitle)}"><h3>${esc(t.pickerTitle)}</h3><p class="hint">${esc(t.pickerWhy)}</p>` +
    `<div class="pfilter"><label class="sr" for="mcp-search-${esc(id)}">${esc(t.search)}</label>` +
    `<input id="mcp-search-${esc(id)}" type="search" data-tool-search="${esc(id)}" placeholder="${esc(t.search)}" value="${esc(picker.query)}" autocomplete="off">` +
    `<label class="check"><input type="checkbox" data-tool-readonly="${esc(id)}"${picker.readOnlyOnly ? " checked" : ""}> ${esc(t.readOnlyOnly)}</label></div>` +
    `<p class="psummary" role="status">${esc(fmt(t.pickerSummary, { a: summary.on, b: summary.total, c: summary.writes }))}</p>` +
    `<div class="tgroups" data-picker-rows="${esc(id)}">${pickerRows(state, id)}</div>` +
    (picker.failure === null ? "" : `<p class="note" role="alert">${esc(picker.failure.message)}</p>`) +
    `<div class="macts"><button type="button" class="primary narrow" data-tools-save="${esc(id)}"${changed === 0 || picker.saving ? " disabled" : ""}>` +
    `${esc(picker.saving ? t.saving : changed === 0 ? t.noChanges : t.saveTools)}</button></div></section>`
  );
}

function testMarkup(state: AppState, server: McpServerView, test: McpTestState): string {
  const t = stringsFor(state).mcp;
  const id = esc(server.id);
  if (test.phase === "running") {
    return (
      `<div class="mtest" role="status" aria-live="polite"><span class="spin" aria-hidden="true"></span> ${esc(t.testRunning)} ` +
      `<button type="button" class="quiet narrow" data-test-stop="${id}">${esc(t.testStop)}</button></div>`
    );
  }
  if (test.phase === "stopped") return `<p class="note" role="status">${esc(t.testStopped)}</p>`;
  if (test.phase === "failed") {
    return `<p class="note" role="alert">${esc(refusalText(stringsFor(state), test.code ?? "", ""))}</p>`;
  }
  const outcome = test.outcome;
  if (outcome === undefined) return "";
  if (!outcome.ok) {
    return `<p class="note" role="alert">${esc(testFailureText(stringsFor(state), outcome.error))}</p>`;
  }
  // A remote server has no package, so nothing to pin.
  const integrity = outcome.integrity;
  const pin =
    integrity === undefined
      ? ""
      : integrity.pinned === integrity.observed
        ? `<span class="set">${esc(t.integrityPinned)}</span>`
        : `<span class="hint inline">${esc(fmt(t.integrityObserved, { a: integrity.observed }))}</span> ` +
          `<button type="button" class="quiet narrow" data-pin="${id}"${test.pinning ? " disabled" : ""}>${esc(t.pin)}</button>`;
  const picker = state.mcp.pickers[server.id];
  return (
    `<div class="mtest ok" role="status"><p>${esc(fmt(t.testServer, { a: outcome.server.name, b: outcome.server.version }))} · ` +
    `${esc(fmt(outcome.toolCount === 1 ? t.toolsOne : t.toolsMany, { n: outcome.toolCount }))}</p>` +
    (integrity === undefined ? "" : `<p class="integ"><span class="k">${esc(t.integrity)}</span> ${pin}</p>`) +
    (outcome.nodeMismatch === undefined
      ? ""
      : `<p class="note" role="note">${esc(fmt(t.testNodeMismatch, { a: outcome.nodeMismatch.required, b: outcome.nodeMismatch.running }))}</p>`) +
    `</div>` +
    (picker === undefined ? "" : pickerMarkup(t, state, server.id, picker))
  );
}

// -- List -------------------------------------------------------------------------

/** Sign in (a primary action while there is no sign-in) or Sign in again (quiet, once there is one). */
function signInButton(t: Strings["mcp"], server: McpServerView, signedOut: boolean, busy: boolean): string {
  const id = esc(server.id);
  const label = signedOut ? t.signIn : t.signInAgain;
  return `<button type="button" class="${signedOut ? "primary" : "quiet"} narrow" data-mcp-signin="${id}"${busy ? " disabled" : ""} aria-label="${esc(fmt(signedOut ? t.signInAria : t.signInAgainAria, { a: server.id }))}">${esc(label)}</button>`;
}

function card(state: AppState, server: McpServerView): string {
  const t = stringsFor(state).mcp;
  const form = state.mcp.form;
  const editing = form !== null && form.mode === "edit" && form.id === server.id;
  const { label, lamp } = stateOf(t, server);
  const live = server.status;
  const test = state.mcp.tests[server.id];
  const id = esc(server.id);
  const tools = live?.toolCount ?? 0;
  const busy = state.mcp.busy.includes(server.id);
  const needs = live?.needsConsent ?? [];
  const oauth = server.oauth;
  const signedOut = needsSignIn(server);
  // Only a card with something to fold gets a clickable header; the folded state lives in the pane so it survives a redraw.
  const hasDetail = editing || test !== undefined;
  const folded = hasDetail && state.mcp.collapsed.includes(server.id);
  const toggle = hasDetail ? ` data-mcp-toggle="${id}" role="button" tabindex="0" aria-expanded="${folded ? "false" : "true"}"` : "";
  return (
    `<article class="mcard${server.enabled ? "" : " off"}" data-mcp-card="${id}">` +
    `<div class="mhead"${toggle}><div class="mtitle"><span class="id">${id}</span> <code class="mpkg">${esc(origin(server))}</code></div>` +
    `<span class="state"><span class="lamp ${lamp}" aria-hidden="true"></span>${esc(label)}</span>` +
    `<label class="switch" aria-label="${esc(fmt(t.enableAria, { a: server.id }))}">` +
    `<input type="checkbox" data-mcp-enable="${id}"${server.enabled ? " checked" : ""}${busy ? " disabled" : ""}><span class="track"></span><span class="knob"></span></label></div>` +
    (live === undefined ? "" : `<p class="mmeta">${esc(fmt(tools === 1 ? t.toolsOne : t.toolsMany, { n: tools }))}</p>`) +
    (oauth === undefined || signedOut ? "" : `<p class="mmeta"><span class="set">${esc(t.signedIn)}</span></p>`) +
    (live?.problem === undefined ? "" : `<p class="note">${esc(live.problem)}</p>`) +
    (live?.listing === undefined ? "" : `<p class="note">${esc(fmt(t.listingProblem, { a: live.listing }))}</p>`) +
    (needs.length === 0
      ? ""
      : `<p class="note" role="status">${esc(fmt(t.needsConsent, { a: needs.join(", ") }))}</p>`) +
    (editing && !folded && form !== null
      ? formMarkup(state, form)
      : `<div class="macts">${oauth === undefined ? "" : signInButton(t, server, signedOut, busy)}<button type="button" class="quiet narrow" data-mcp-edit="${id}">${esc(t.edit)}</button>` +
        `<button type="button" class="quiet narrow" data-mcp-test="${id}"${test?.phase === "running" ? " disabled" : ""}>${esc(t.test)}</button>` +
        `<button type="button" class="quiet narrow" data-mcp-remove="${id}" aria-label="${esc(fmt(t.removeAria, { a: server.id }))}">${esc(t.remove)}</button></div>`) +
    (test === undefined || folded ? "" : testMarkup(state, server, test)) +
    `</article>`
  );
}

function invalidCard(t: Strings["mcp"], entry: { readonly id: string; readonly reason: string }): string {
  return (
    `<article class="mcard bad" data-mcp-invalid="${esc(entry.id)}"><div class="mhead"><div class="mtitle"><span class="id">${esc(entry.id)}</span></div></div>` +
    `<p class="note" role="status">${esc(fmt(t.invalidReason, { a: entry.reason }))}</p>` +
    `<div class="macts"><button type="button" class="quiet narrow" data-mcp-remove="${esc(entry.id)}" aria-label="${esc(fmt(t.removeAria, { a: entry.id }))}">${esc(t.remove)}</button></div></article>`
  );
}

export function mcpView(state: AppState): string {
  const t = stringsFor(state).mcp;
  const list = state.mcp.list;
  const adding = state.mcp.form?.mode === "add" ? state.mcp.form : null;
  const head =
    `<div class="bar"><h1>${esc(t.title)}</h1></div>` +
    `<p class="sub">${esc(t.explain)}</p><p class="note" role="note">${esc(t.notSandbox)}</p>`;
  if (list === null) return `${head}<p class="empty">${esc(state.mcp.failed ? t.loadFailed : t.loading)}</p>`;

  const cards = list.servers.map((server) => card(state, server)).join("");
  const invalid =
    list.invalid.length === 0
      ? ""
      : `<h2 class="caption">${esc(t.invalidTitle)}</h2><p class="hint">${esc(t.invalidWhy)}</p>${list.invalid.map((entry) => invalidCard(t, entry)).join("")}`;
  return (
    head +
    (list.runtime.reported ? "" : `<p class="hint" role="status">${esc(t.statusUnavailable)}</p>`) +
    `<h2 class="caption">${esc(t.installedTitle)}</h2>` +
    (list.servers.length === 0 && list.invalid.length === 0 ? `<p class="empty">${esc(t.empty)}</p>` : cards) +
    invalid +
    (adding === null ? catalogMarkup(state) : formMarkup(state, adding))
  );
}

/** The confirm dialog, or nothing. Built from the test the owner is looking at, so it shows what they would be confirming. */
export function mcpDialogMarkup(state: AppState): string {
  const dialog = state.mcp.dialog;
  if (dialog === null) return "";
  const t = stringsFor(state).mcp;
  if (dialog.kind === "remove") {
    return (
      `<div class="dialog" role="document"><header><h2 id="mcpDialogTitle">${esc(fmt(t.removeTitle, { a: dialog.id }))}</h2></header>` +
      `<p>${esc(dialog.invalid ? t.removeInvalidBody : t.removeBody)}</p>` +
      `<div class="macts"><button type="button" class="primary narrow" data-dialog-confirm>${esc(t.remove)}</button>` +
      `<button type="button" class="quiet narrow" data-dialog-cancel>${esc(t.cancel)}</button></div></div>`
    );
  }
  const tool = state.mcp.pickers[dialog.id]?.tools.find((candidate) => candidate.name === dialog.tool);
  if (tool === undefined) return "";
  const annotations = Object.keys(tool.annotations).length === 0 ? t.consentNone : JSON.stringify(tool.annotations, null, 2);
  return (
    `<div class="dialog" role="document"><header><h2 id="mcpDialogTitle">${esc(fmt(t.consentTitle, { a: tool.name }))}</h2></header>` +
    `<p class="note"><strong>${esc(t.consentWarn)}</strong></p>` +
    `<p>${badges(t, tool)}</p>` +
    `<h3>${esc(t.consentDescription)}</h3><p class="tdesc">${esc(tool.description ?? t.consentNone)}</p>` +
    `<h3>${esc(t.consentAnnotations)}</h3><pre>${esc(annotations)}</pre>` +
    `<div class="macts"><button type="button" class="primary narrow" data-dialog-confirm>${esc(t.consentConfirm)}</button>` +
    `<button type="button" class="quiet narrow" data-dialog-cancel>${esc(t.cancel)}</button></div></div>`
  );
}
