import { esc } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import { PRIMARY } from "../permissions-model.js";
import { stringsFor, type AppState } from "../state.js";
import {
  EXPIRIES,
  curlExample,
  dateWords,
  mayChangeData,
  reachWords,
  summaryWords,
  type FormModule,
  type TokenRow,
  type TokensAnswer,
} from "../tokens-model.js";

/**
 * "API access", under the MCP connection in the Connect pane: where the REST
 * API is, the tokens that can use it, and the form that makes one.
 *
 * Built as strings from the state, like the other views. Everything that comes
 * from a token, a connector or the server goes through `esc`. This section is
 * redrawn on its own (the MCP part above it keeps what is revealed), and the
 * only place a secret is ever written into the page is `secretBlock`, from the
 * state's `created`, which Done empties.
 */

/** The guide the section links to. */
export const GUIDE_URL = "https://github.com/getpontix/pontix/blob/main/docs/rest-api.md";

/** The section with its wrapper: what the Connect view appends. */
export function apiAccessSection(state: AppState): string {
  return `<section id="apiAccess" class="api-access" aria-labelledby="apiAccessTitle">${apiAccessInner(state)}</section>`;
}

/** What goes inside the wrapper, so a change redraws this part only. */
export function apiAccessInner(state: AppState): string {
  const t = stringsFor(state).tokens;
  const pane = state.tokens;
  const answer = pane.answer;
  const head = `<h2 id="apiAccessTitle" tabindex="-1">${esc(t.title)}</h2><p class="sub">${esc(t.intro)}</p>`;
  if (answer === null) return head + `<p class="${pane.failed ? "note" : "empty"}" role="status">${esc(pane.failed ? t.loadFailed : t.loading)}</p>`;

  return (
    head +
    addressBlock(state, answer) +
    (pane.created === null ? "" : secretBlock(state, answer)) +
    (pane.failed ? staleNote(t) : "") +
    (answer.state === "unreadable" ? `<p class="note" role="status">${esc(fmt(t.unreadable, { a: answer.file ?? "api-tokens.json" }))}</p>` : listBlock(state, answer)) +
    (answer.state === "ok" && answer.modulesUnavailable === true ? unavailableNote(t) : "") +
    // The form that says it is hidden then, and this is the one error that asks the owner to act.
    (answer.state === "ok" && answer.modulesUnavailable === true && pane.formOpen && pane.formError === "errUnknown" ? formErrorLine(state) : "") +
    (answer.state === "ok" && answer.modulesUnavailable !== true && pane.created === null ? (pane.formOpen ? formBlock(state, answer) : createButton(state)) : "")
  );
}

/** What is on screen is the last answer that came; say so when the newest read did not. */
function staleNote(t: Strings["tokens"]): string {
  return `<p class="note" role="status">${esc(t.staleList)} <button type="button" class="quiet narrow" data-tk-retry>${esc(t.retry)}</button></p>`;
}

/** The tokens are listed, the form is not: without the connectors there is nothing to choose from. */
function unavailableNote(t: Strings["tokens"]): string {
  return `<p class="note" role="status">${esc(t.modulesUnavailable)} <button type="button" class="quiet narrow" data-tk-retry>${esc(t.retry)}</button></p>`;
}

function addressBlock(state: AppState, answer: TokensAnswer): string {
  const t = stringsFor(state).tokens;
  return (
    `<div class="kv"><span class="k">${esc(t.baseUrl)}</span><code>${esc(answer.baseUrl)}</code>` +
    `<button type="button" class="quiet narrow" data-tk-copy-url>${esc(t.copy)}</button></div>` +
    (answer.baseUrlIsDefault ? `<p class="hint">${esc(t.baseUrlDefault)}</p>` : "") +
    `<p class="hint">${esc(t.proxyNote)} <a href="${esc(GUIDE_URL)}" target="_blank" rel="noopener noreferrer">${esc(t.guide)}</a></p>`
  );
}

/** The secret, once, with what to do with it. Present only while the state holds it. */
function secretBlock(state: AppState, answer: TokensAnswer): string {
  const t = stringsFor(state).tokens;
  const created = state.tokens.created;
  if (created === null) return "";
  return (
    `<div class="tksecret" role="region" aria-labelledby="tkSecretTitle">` +
    `<h3 id="tkSecretTitle" tabindex="-1">${esc(t.secretTitle)}</h3>` +
    `<p class="note"><strong>${esc(t.secretOnce)}</strong></p>` +
    `<div class="kv"><span class="k">${esc(fmt(t.secretLabel, { a: created.name }))}</span><code class="secret" data-tk-secret>${esc(created.secret)}</code>` +
    `<button type="button" class="quiet narrow" data-tk-copy-secret>${esc(t.copy)}</button></div>` +
    `<p class="caption">${esc(t.exampleTitle)}</p><pre>${esc(curlExample(answer.baseUrl))}</pre>` +
    `<p class="hint">${esc(t.exampleHint)}</p>` +
    `<div class="macts"><button type="button" class="quiet narrow" data-tk-copy-example>${esc(t.copyExample)}</button>` +
    `<button type="button" class="primary narrow" data-tk-done>${esc(t.done)}</button></div></div>`
  );
}

function listBlock(state: AppState, answer: TokensAnswer): string {
  const t = stringsFor(state).tokens;
  const problems =
    answer.problems.length === 0
      ? ""
      : `<p class="note" role="status">${esc(answer.problems.length === 1 ? t.problemsOne : fmt(t.problemsMany, { n: answer.problems.length }))}</p>`;
  const error = state.tokens.listError === null ? "" : `<p class="verdict bad" role="alert">${esc(t[state.tokens.listError])}</p>`;
  const rows =
    answer.tokens.length === 0
      ? `<p class="empty">${esc(t.empty)}</p>`
      : `<ul class="tokens" aria-label="${esc(t.list)}">${answer.tokens.map((token) => row(state, token, answer.modules)).join("")}</ul>`;
  return problems + rows + error;
}

function row(state: AppState, token: TokenRow, modules: readonly FormModule[]): string {
  const t = stringsFor(state).tokens;
  const locale = state.locale;
  // In words: an expired token is not only a different colour.
  const expiry =
    token.expiresAt === undefined
      ? t.neverExpires
      : fmt(token.expired ? t.expiredOn : t.expiresOn, { a: dateWords(token.expiresAt, locale) });
  return (
    `<li class="tkrow${token.expired ? " expired" : ""}"><div class="tkmain"><strong>${esc(token.name)}</strong>` +
    accessTag(token, modules, t) +
    `</div>` +
    `<div class="tkreach">${esc(t.reach)}: ${esc(reachWords(token.scope, t, modules))}</div>` +
    `<div class="tkmeta">${esc(fmt(t.createdOn, { a: dateWords(token.createdAt, locale) }))} · ${token.expired ? `<strong>${esc(expiry)}</strong>` : esc(expiry)}</div>` +
    `<button type="button" class="quiet narrow" data-tk-revoke="${esc(token.id)}" aria-label="${esc(fmt(t.revokeAria, { a: token.name }))}">${esc(t.revoke)}</button></li>`
  );
}

/** "Can change data" only where a tool it reaches can; writes allowed over read-only tools says so. */
function accessTag(token: TokenRow, modules: readonly FormModule[], t: Strings["tokens"]): string {
  if (!token.scope.writes) return `<span class="tag">${esc(t.accessRead)}</span>`;
  return mayChangeData(token.scope.modules, modules)
    ? `<span class="tag writes">${esc(t.accessWrite)}</span>`
    : `<span class="tag">${esc(t.accessWriteNone)}</span>`;
}

function formErrorLine(state: AppState): string {
  const t = stringsFor(state).tokens;
  const { draft, formError } = state.tokens;
  if (formError === null) return "";
  return `<p id="tkError" tabindex="-1" class="verdict bad" role="alert">${esc(formError === "errUnknown" ? fmt(t.errUnknown, { a: draft.name.trim() }) : t[formError])}</p>`;
}

function createButton(state: AppState): string {
  const t = stringsFor(state).tokens;
  return `<div class="macts"><button type="button" class="primary narrow" data-tk-create>${esc(t.create)}</button></div>`;
}

function formBlock(state: AppState, answer: TokensAnswer): string {
  const t = stringsFor(state).tokens;
  const { draft, formError, creating } = state.tokens;

  const expiryNames = { "30": t.expiry30, "90": t.expiry90, "365": t.expiry365, never: t.expiryNever } as const;
  const reach =
    `<fieldset id="tkReach" tabindex="-1"><legend>${esc(t.reachLegend)}</legend>` +
    `<label class="check"><input type="radio" name="tk-reach" value="chosen" data-tk-reach${draft.reach === "chosen" ? " checked" : ""}> ${esc(t.reachChosen)}</label>` +
    `<label class="check"><input type="radio" name="tk-reach" value="all" data-tk-reach${draft.reach === "all" ? " checked" : ""}> ${esc(t.reachEverything)}</label></fieldset>`;

  const modules =
    draft.reach !== "chosen"
      ? ""
      : `<fieldset id="tkModules" tabindex="-1"><legend>${esc(t.modulesLegend)}</legend>` +
        (answer.modules.length === 0
          ? `<p class="hint inline">${esc(t.noModules)}</p>`
          : answer.modules.map((module) => moduleChoice(state, module)).join("")) +
        `</fieldset>`;

  const summary = summaryWords(draft, answer.modules, t, state.locale, Date.now())
    .map((line) => `<p>${esc(line)}</p>`)
    .join("");

  return (
    `<form class="mform" data-tk-form novalidate aria-label="${esc(t.formTitle)}">` +
    `<h3>${esc(t.formTitle)}</h3>` +
    `<div class="kv"><label class="k" for="tkName">${esc(t.nameLabel)}</label>` +
    `<input id="tkName" data-tk-name maxlength="80" autocomplete="off" aria-describedby="tkNameHint"${formError === "errName" ? ' aria-invalid="true"' : ""} value="${esc(draft.name)}"></div>` +
    `<p id="tkNameHint" class="hint inline">${esc(t.nameHint)}</p>` +
    reach +
    modules +
    `<label class="check"><input type="checkbox" data-tk-writes${draft.writes ? " checked" : ""}> ${esc(t.writesLabel)}</label>` +
    `<p class="note warn">${esc(t.writesWarn)}${draft.writes ? ` ${esc(t.writesPermissions)}` : ""}</p>` +
    `<div class="kv"><label class="k" for="tkExpiry">${esc(t.expiryLabel)}</label><select id="tkExpiry" data-tk-expiry>` +
    EXPIRIES.map((value) => `<option value="${value}"${draft.expiry === value ? " selected" : ""}>${esc(expiryNames[value])}</option>`).join("") +
    `</select></div>` +
    (draft.expiry === "never" ? `<p class="hint inline">${esc(t.expiryNeverWarn)}</p>` : "") +
    `<div class="tksummary"><h4>${esc(t.summaryTitle)}</h4>${summary}</div>` +
    formErrorLine(state) +
    `<div class="macts"><button type="submit" class="primary narrow" data-tk-submit${creating ? " disabled" : ""}>${esc(creating ? t.creating : t.create)}</button>` +
    `<button type="button" class="quiet narrow" data-tk-cancel>${esc(t.cancel)}</button></div></form>`
  );
}

/** One connector or server: a checkbox, and when it is ticked the limits it can take. */
function moduleChoice(state: AppState, module: FormModule): string {
  const t = stringsFor(state).tokens;
  const choice = state.tokens.draft.modules[module.id];
  const id = esc(module.id);
  const head =
    `<label class="check"><input type="checkbox" data-tk-module="${id}"${choice === undefined ? "" : " checked"}> ` +
    `${esc(module.name)}${module.kind === "mcp-server" ? ` <span class="tag">${esc(t.kindServer)}</span>` : ""}</label>`;
  if (choice === undefined) return head;

  const tools =
    module.tools.length === 0
      ? ""
      : `<fieldset class="limit"><legend>${esc(fmt(t.toolsLegend, { a: module.name }))}</legend><p class="hint inline">${esc(t.toolsHint)}</p>` +
        module.tools
          .map(
            (tool) =>
              `<label class="check"><input type="checkbox" data-tk-tool="${id}" data-tk-name-of="${esc(tool.name)}"${choice.tools.includes(tool.name) ? " checked" : ""}> ` +
              `<code>${esc(tool.name)}</code>${tool.write === true ? ` <span class="tag writes">${esc(t.toolChanges)}</span>` : ""}</label>`,
          )
          .join("") +
        `</fieldset>`;
  // One account has nothing to choose between.
  const accounts =
    module.accounts.length < 2
      ? ""
      : `<fieldset class="limit"><legend>${esc(fmt(t.accountsLegend, { a: module.name }))}</legend><p class="hint inline">${esc(t.accountsHint)}</p>` +
        module.accounts
          .map((account) => {
            const stored = account.primary ? PRIMARY : account.name;
            return (
              `<label class="check"><input type="checkbox" data-tk-account="${id}" data-tk-name-of="${esc(stored)}"${choice.accounts.includes(stored) ? " checked" : ""}> ` +
              `${esc(account.name)}${account.primary ? ` <span class="tag">${esc(t.mainAccount)}</span>` : ""}</label>`
            );
          })
          .join("") +
        `</fieldset>`;
  return head + tools + accounts;
}

/** The revoke confirmation, in the page's one dialog. Nothing when none is open. */
export function tokenDialogMarkup(state: AppState): string {
  const dialog = state.tokens.dialog;
  if (dialog === null) return "";
  const t = stringsFor(state).tokens;
  return (
    `<div class="dialog" role="document"><header><h2 id="mcpDialogTitle">${esc(fmt(t.revokeTitle, { a: dialog.name }))}</h2></header>` +
    `<p class="note"><strong>${esc(t.revokeBody)}</strong></p>` +
    `<div class="macts"><button type="button" class="primary narrow" data-dialog-confirm>${esc(t.revokeConfirm)}</button>` +
    `<button type="button" class="quiet narrow" data-dialog-cancel>${esc(t.cancel)}</button></div></div>`
  );
}
