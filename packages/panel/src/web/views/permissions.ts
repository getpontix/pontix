import type { PanelModule } from "../contract.js";
import { describes, esc } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import {
  ALL,
  QUICK_BLOCKS,
  bareName,
  blockAccount,
  findRule,
  grantAccount,
  hasSeveralAccounts,
  scopeOf,
  shownAccount,
  toolInScope,
  type DenyRule,
  type PanelTool,
} from "../permissions-model.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * What the owner sees and presses to allow or block a connector's tools.
 *
 * Built as strings from the state, like the other views. The state of every
 * tool comes from the server, which decides it with the same code the running
 * server uses; this file only chooses words and buttons for it. Everything from
 * panel.json or an adapter goes through `esc`.
 */

/** The attributes that say which rule a button stands for; an absent field is left out, not empty. */
function ruleAttrs(id: string, rule: DenyRule): string {
  return (
    ` data-module="${esc(id)}"` +
    (rule.access === undefined ? "" : ` data-access="${esc(rule.access)}"`) +
    (rule.tool === undefined ? "" : ` data-tool="${esc(rule.tool)}"`) +
    (rule.account === undefined ? "" : ` data-account="${esc(rule.account)}"`)
  );
}

/** Whether the controls may be used: only when the rules were read and can be rewritten safely. */
function editable(module: PanelModule): boolean {
  return module.permissions?.state === "ok";
}

/** The account choice, notices and quick blocks above a connector's tools. */
export function permissionsToolbar(module: PanelModule, state: AppState): string {
  const permissions = module.permissions;
  if (permissions === undefined) return "";
  const t = stringsFor(state).permissions;
  const scope = scopeOf(state.perm, module);

  const notice =
    permissions.state === "unreadable"
      ? `<p class="note" role="status">${esc(fmt(t.unreadable, { a: module.displayName }))}</p>`
      : permissions.state === "locked"
        ? `<p class="note" role="status">${esc(fmt(t.locked, { a: module.displayName }))}</p>`
        : "";
  if (!editable(module)) return notice;

  const choose = hasSeveralAccounts(module)
    ? `<p class="scope"><label for="perm-scope-${esc(module.id)}">${esc(t.scopeLabel)}</label> ` +
      `<select id="perm-scope-${esc(module.id)}" data-perm-scope="${esc(module.id)}">` +
      `<option value="${ALL}"${scope === ALL ? " selected" : ""}>${esc(t.allAccounts)}</option>` +
      module.accounts
        .map((account) => `<option value="${esc(account.name)}"${scope === account.name ? " selected" : ""}>${esc(account.name)}</option>`)
        .join("") +
      `</select></p>`
    : "";

  const account = blockAccount(module, scope);
  const label = scope === ALL ? t.allAccounts : scope;
  const quick = QUICK_BLOCKS.map(({ key, rule }) => {
    const full: DenyRule = { ...rule, ...(account === undefined ? {} : { account }) };
    const on = findRule(module, full) !== undefined;
    const words = {
      write: [t.blockWrites, t.unblockWrites],
      third_party: [t.blockThirdParty, t.unblockThirdParty],
      read: [t.blockReads, t.unblockReads],
    }[key];
    return (
      `<button type="button" class="quiet narrow" data-perm-deny="${on ? "remove" : "add"}"${ruleAttrs(module.id, full)}>` +
      `${esc(on ? words[1] : words[0])}</button>`
    );
  }).join("");

  return (
    notice +
    choose +
    `<div class="quick" role="group" aria-label="${esc(fmt(t.quickTitle, { a: label }))}">${quick}</div>`
  );
}

/** The agreement for a tool that returns other people's data: its words and its one button. */
function thirdPartyPart(module: PanelModule, tool: PanelTool, t: Strings["permissions"], strings: Strings, withButton: boolean): { line: string; button: string } {
  if (tool.thirdPartyData === undefined || tool.thirdPartyData.length === 0) return { line: "", button: "" };
  const allowed = tool.consent === "allowed";
  const line = tool.thirdPartyFlag === true ? t.thirdPartyFlag : allowed ? t.thirdPartyOn : tool.consent === "stale" ? t.thirdPartyStale : t.thirdPartyOff;
  const button =
    withButton && tool.consentKey !== undefined
      ? `<button type="button" class="quiet narrow" data-consent="${esc(module.id)}" data-tool="${esc(tool.consentKey)}" data-allow="${allowed ? "0" : "1"}">` +
        `${esc(allowed ? strings.consentRevoke : strings.consentAllow)}</button>`
      : "";
  return { line, button };
}

/**
 * One tool's access: what it is now in the chosen scope, whether the server
 * would run it, and what can be done about each gate (blocked, writes, other
 * people's data). The state is said in words, so it is not carried by a colour.
 */
export function accessCell(module: PanelModule, tool: PanelTool, state: AppState): string {
  const strings = stringsFor(state);
  const t = strings.permissions;
  const scope = scopeOf(state.perm, module);
  const now = toolInScope(tool, scope);
  const name = bareName(module.id, tool.name);
  const account = blockAccount(module, scope);
  const rule: DenyRule = { tool: name, ...(account === undefined ? {} : { account }) };
  const hasRules = module.permissions !== undefined;
  const can = editable(module);
  const third = thirdPartyPart(module, tool, t, strings, true);

  const lines: string[] = [];
  if (hasRules) {
    if (now.blocked === "all") lines.push(`<strong>${esc(t.blocked)}</strong>`);
    else if (now.blocked === "some") lines.push(`<strong>${esc(fmt(t.blockedOn, { a: now.blockedOn.join(", ") }))}</strong>`);
  }
  if (!hasRules || now.blocked !== "all") {
    const gates: string[] = [];
    if (hasRules && !tool.readOnly) {
      if (now.openedOn.length === 0) gates.push(esc(now.flagUnknown ? t.writeUnknown : t.writeOff));
      else if (now.openedOn.every((opened) => opened.how === "flag") && now.openedOn.length === now.covers) gates.push(esc(t.writeOnFlag));
      else if (now.covers === 1) gates.push(esc(now.openedOn[0]?.how === "flag" ? t.writeOnFlag : t.writeOnGrant));
      else gates.push(esc(fmt(t.writeOnAccounts, { a: now.openedOn.map((opened) => opened.account).join(", ") })));
      // Some accounts open and another not known: naming only the open ones would read as "off" for it.
      if (now.openedOn.length > 0 && now.flagUnknown) gates.push(esc(t.writeUnknown));
    }
    if (third.line !== "") gates.push(esc(third.line));
    lines.push(...gates);
    // What the server says it would run, when no gate has anything to add.
    if (hasRules && gates.length === 0 && now.available) lines.push(esc(t.available));
  } else if (!tool.readOnly && now.openedOn.length > 0) {
    lines.push(`<span class="others">${esc(t.blockedWasOpen)}</span>`);
  }

  const actions: string[] = [];
  if (can) {
    const exact = findRule(module, rule) !== undefined;
    if (exact) {
      actions.push(`<button type="button" class="quiet narrow" data-perm-deny="remove"${ruleAttrs(module.id, rule)}>${esc(t.unblock)}</button>`);
    } else if (now.blocked === "all") {
      // One rule is named, so the owner knows what to remove; several are left to the list.
      const only = now.blockers.length === 1 ? module.permissions?.rules[now.blockers[0] as number] : undefined;
      lines.push(
        `<span class="hint">${esc(only === undefined ? t.otherRule : fmt(t.blockedByRule, { a: sentence(module, only.rule, t) }))}</span>`,
      );
    } else {
      actions.push(`<button type="button" class="quiet narrow" data-perm-deny="add"${ruleAttrs(module.id, rule)}>${esc(t.block)}</button>`);
    }
    if (!tool.readOnly) {
      const grantFor = grantAccount(module, scope);
      const opened = grantFor === undefined ? undefined : now.openedOn.find((entry) => shownAccount(module, grantFor) === entry.account);
      const grantAttrs = grantFor === undefined ? "" : ` data-module="${esc(module.id)}" data-tool="${esc(name)}" data-account="${esc(grantFor)}"`;
      if (grantFor === undefined) {
        lines.push(`<span class="hint">${esc(t.chooseAccount)}</span>`);
      } else if (opened?.how === "grant") {
        actions.push(`<button type="button" class="quiet narrow" data-perm-revoke${grantAttrs}>${esc(t.revoke)}</button>`);
      } else if (opened?.how === "flag") {
        lines.push(`<span class="hint">${esc(t.flagNote)}</span>`);
      } else if (now.blocked !== "all") {
        actions.push(`<button type="button" class="quiet narrow" data-perm-allow${grantAttrs}>${esc(t.allow)}</button>`);
      }
    }
  }
  if (third.button !== "") actions.push(third.button);

  return `<td role="cell" class="access">${lines.map((line) => `<div>${line}</div>`).join("")}${
    actions.length === 0 ? "" : `<div class="acts">${actions.join("")}</div>`
  }</td>`;
}

/** The connector's rules in plain words, each one removable, so a hand-written rule is not hidden. */
export function rulesList(module: PanelModule, state: AppState): string {
  const permissions = module.permissions;
  if (permissions === undefined || permissions.state === "unreadable") return "";
  const t = stringsFor(state).permissions;
  const items = [
    ...permissions.rules.map(
      ({ rule, matchesNoTool }, index) =>
        item(sentence(module, rule, t), `data-perm-remove-rule="${index}" data-module="${esc(module.id)}"`, t, editable(module), matchesNoTool === true),
    ),
    ...permissions.grants.map((grant, index) => {
      const text = fmt(t.grantRule, { a: grant.tool, b: shownAccount(module, grant.account) });
      const dated = grant.confirmedAt === undefined ? text : fmt(t.grantDate, { a: text, b: grant.confirmedAt.slice(0, 10) });
      return item(dated, `data-perm-remove-grant="${index}" data-module="${esc(module.id)}"`, t, editable(module), grant.matchesNoTool === true);
    }),
  ];
  return (
    `<p class="caption">${esc(fmt(t.rulesTitle, { a: module.displayName }))}</p>` +
    (items.length === 0 ? `<p class="hint">${esc(t.rulesNone)}</p>` : `<ul class="rules">${items.join("")}</ul>`)
  );
}

function item(text: string, attrs: string, t: Strings["permissions"], can: boolean, matchesNoTool: boolean): string {
  return (
    // In words, not colour: a rule that matches nothing looks like a rule that works.
    `<li><span>${esc(text)}${matchesNoTool ? ` <em class="others">${esc(t.ruleNoTool)}</em>` : ""}</span>` +
    (can
      ? ` <button type="button" class="quiet narrow" ${attrs} aria-label="${esc(fmt(t.removeAria, { a: text }))}">${esc(t.remove)}</button>`
      : "") +
    `</li>`
  );
}

/** A deny rule as a sentence. Every field combines, so each one adds to the sentence. */
export function sentence(module: PanelModule, rule: DenyRule, t: Strings["permissions"]): string {
  const when = rule.access === "write" ? t.whenWrites : rule.access === "read" ? t.whenReads : t.whenThirdParty;
  const base =
    rule.tool !== undefined
      ? rule.access === undefined
        ? fmt(t.ruleTool, { a: rule.tool })
        : fmt(t.ruleToolWhen, { a: rule.tool, b: when })
      : rule.access === "write"
        ? t.ruleWrites
        : rule.access === "read"
          ? t.ruleReads
          : rule.access === "third_party"
            ? t.ruleThirdParty
            : t.ruleAll;
  return rule.account === undefined ? base : fmt(t.ruleOn, { a: base, b: shownAccount(module, rule.account) });
}

/** The confirmation the owner gives, or the warning before a block comes off. Nothing, when none is open. */
export function permissionDialogMarkup(state: AppState): string {
  const dialog = state.perm.dialog;
  if (dialog === null) return "";
  const t = stringsFor(state).permissions;
  const module = state.modules.find((candidate) => candidate.id === dialog.id);
  if (module === undefined) return "";

  if (dialog.kind === "reopen") {
    return (
      `<div class="dialog" role="document"><header><h2 id="mcpDialogTitle">${esc(t.reopenTitle)}</h2></header>` +
      `<p class="note"><strong>${esc(fmt(t.reopenBody, { a: dialog.tools.join(", ") }))}</strong></p>` +
      `<div class="macts"><button type="button" class="primary narrow" data-dialog-confirm>${esc(t.reopenConfirm)}</button>` +
      `<button type="button" class="quiet narrow" data-dialog-cancel>${esc(t.cancel)}</button></div></div>`
    );
  }
  const tool = module.tools.find((candidate) => bareName(module.id, candidate.name) === dialog.tool);
  return (
    `<div class="dialog" role="document"><header><h2 id="mcpDialogTitle">${esc(fmt(t.allowTitle, { a: dialog.tool }))}</h2></header>` +
    `<p>${esc(fmt(t.allowFor, { a: module.displayName, b: shownAccount(module, dialog.account) }))}</p>` +
    `<p class="note"><strong>${esc(t.allowWarn)}</strong></p>` +
    `<h3>${esc(t.allowDescription)}</h3><p class="tdesc">${esc(tool === undefined ? "" : describes(tool, state.locale))}</p>` +
    `<div class="macts"><button type="button" class="primary narrow" data-dialog-confirm>${esc(t.allowConfirm)}</button>` +
    `<button type="button" class="quiet narrow" data-dialog-cancel>${esc(t.cancel)}</button></div></div>`
  );
}
