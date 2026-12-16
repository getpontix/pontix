import type { ModuleUpdate, PanelAccount, PanelModule } from "../contract.js";
import { describes, esc, layerRefusalText, mark, sourceKindLabel, statusOf, summarise } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";
import { accessCell, permissionsToolbar, rulesList } from "./permissions.js";

/**
 * What is installed, what it needs, and what it can do.
 *
 * Built as a string and returned, so a test can read what a given state
 * renders without a browser anywhere near it.
 */
export function modulesView(state: AppState): string {
  const t = stringsFor(state);
  const added = state.modules.filter((module) => module.enabled);
  const ready = added.filter((module) => module.configured).length;
  // Persistent, not a toast: until the file is fixed, every change is refused.
  const unreadable =
    state.configUnreadable === null ? "" : `<p class="note">${esc(fmt(t.configUnreadable, { a: state.configUnreadable }))}</p>`;
  // One note per enabled connector that is not installed: its own problem, not a failure of the list.
  const pending = state.pendingInstalls
    .map((install) => {
      const reason = layerRefusalText(t, install.code);
      const text =
        install.state === "unchecked"
          ? install.retrying === false
          ? t.startupInstall.uncheckedGaveUp
          : t.startupInstall.unchecked
          : install.state === "installing"
            ? t.startupInstall.installing
            : install.state === "waiting"
              ? t.startupInstall.waiting
              : install.state === "needs_install"
                ? install.code === "registry_off"
                  ? t.startupInstall.registryOff
                  : t.startupInstall.needsInstall
                : t.startupInstall.failed;
      return `<p class="note">${esc(fmt(text, { a: install.id, b: reason }))}</p>`;
    })
    .join("");
  // Also persistent: the flag overrides every choice below, so it is said
  // wherever those choices are made. Only a server that reports it is believed.
  const allowAll = state.activity.allowThirdPartyData === true ? `<p class="note">${esc(t.allowThirdPartyDataNotice)}</p>` : "";

  if (added.length === 0) {
    return (
      `<div class="bar"><h1>${esc(t.modulesTitle)}</h1></div>` +
      unreadable +
      pending +
      allowAll +
      `<p class="sub">${esc(t.modulesSub)}</p>` +
      `<p class="empty">${esc(t.modulesEmpty)}</p>`
    );
  }

  return (
    `<div class="bar"><h1>${esc(t.modulesTitle)}</h1>` +
    `<div class="summary"><span class="lamp ${ready > 0 ? "live" : "dark"}"></span>` +
    `${esc(fmt(t.modulesReadyOf, { a: ready, b: added.length }))}</div></div>` +
    unreadable +
    pending +
    allowAll +
    `<p class="sub">${esc(t.modulesSub)}</p>` +
    `<div class="board">${added.map((module) => row(module, state, t)).join("")}</div>`
  );
}

/**
 * A connector's sampled colours, which live in the registry and nowhere else.
 *
 * `pontix inspect` reports what an adapter declares, and an adapter declares
 * no brand — colours were sampled from artwork by whoever added the connector
 * to `catalog.json`, so that is where they are read from. This lookup is the
 * reason a connector keeps its own colours once it is installed; before the
 * views were typed the code asked the module for a field it never had, so every
 * installed connector silently fell back to a generated hue.
 */
function brandOf(state: AppState, id: string): Readonly<Record<string, string>> | undefined {
  return state.catalog.find((entry) => entry.id === id)?.brand;
}

function row(module: PanelModule, state: AppState, t: Strings): string {
  const status = statusOf(module, t);
  const missing = module.credentials.filter((field) => field.required && !field.set);
  const update = pendingUpdate(module, state);

  return (
    `<article class="row${module.enabled ? "" : " off"}" data-id="${esc(module.id)}">` +
    `<div class="head">` +
    mark(module.id, module.displayName, brandOf(state, module.id), state.icons) +
    `<span><span class="id">${esc(module.displayName)}</span>` +
    (module.version === undefined ? "" : `<span class="ver">v${esc(module.version)}</span>`) +
    ` ` +
    `<span class="name">${esc(sourceKindLabel(t, module.sourceKind))}</span></span>` +
    `<span class="state">` +
    (update === undefined
      ? ""
      : `<span class="upd">${esc(fmt(t.updateAvailable, { a: module.version ?? "", b: update.latest }))}</span>`) +
    (fieldNames(module, t).badge
      ? `<span class="unconfirmed" title="${esc(fieldNames(module, t).text)}">${esc(t.unverified)}</span> `
      : "") +
    `<span class="lamp ${status.cls}"></span>${esc(status.text)}</span>` +
    `<label class="switch" aria-label="${esc(fmt(t.enableAria, { a: module.displayName }))}">` +
    `<input type="checkbox"${module.enabled ? " checked" : ""}>` +
    `<span class="track"></span><span class="knob"></span></label>` +
    `</div>` +
    `<div class="body">` +
    // Where the panel keeps credentials, each account says what it is missing
    // by a name a person reads; the variables matter only to an environment file.
    (module.enabled && missing.length > 0 && !state.canStore
      ? `<p class="note">${esc(
          fmt(t.notConfigured, { a: missing.map((field) => field.env).join(", ") }),
        )}</p>`
      : "") +
    fieldNamesNote(module, t) +
    layerNotice(module, state, t) +
    humanCheckNotice(module, t) +
    (update === undefined ? "" : updateNotice(module, update.latest, state, t)) +
    accounts(module, state, t) +
    tools(module, state, t) +
    `</div></article>`
  );
}

/**
 * What to say about a connector's field names, and whether to flag it.
 *
 * Only an undocumented API (private, or driven through a browser) publishes no
 * schema; an official API or an export the person made themselves does, so
 * there is nothing to confirm and the warning would be false. For the others,
 * the person's own account is the evidence: a passing run settles it, a failing
 * one names what broke, and until an account is connected nothing can be said,
 * so the note stays mild instead of asking for something that cannot be done.
 */
function fieldNames(
  module: PanelModule,
  t: Strings,
): { readonly kind: "sub" | "note" | "none"; readonly badge: boolean; readonly text: string } {
  if (module.verifiedAt !== undefined) {
    return { kind: "sub", badge: false, text: fmt(t.verified, { a: module.verifiedAt }) };
  }
  if (module.sourceKind !== "private_api" && module.sourceKind !== "browser_automation") {
    return { kind: "none", badge: false, text: "" };
  }
  // Wins over an older answer: a run in flight is about to replace it.
  if (module.confirming === true) return { kind: "sub", badge: false, text: t.confirming };
  const found = module.confirmation;
  if (found?.ok === true) return { kind: "sub", badge: false, text: fmt(t.confirmedLocal, { a: found.at }) };
  if (found !== undefined) {
    const what = (found.failed ?? []).map((item) => `${item.tool} (${item.problem})`).join("; ");
    return { kind: "note", badge: true, text: fmt(t.confirmFailed, { a: what === "" ? "?" : what }) };
  }
  const connected = module.accounts.some((account) =>
    account.credentials.every((field) => !field.required || field.set),
  );
  return connected
    ? { kind: "note", badge: true, text: t.unverifiedWhy }
    : { kind: "sub", badge: true, text: t.confirmedOnConnect };
}

function fieldNamesNote(module: PanelModule, t: Strings): string {
  const { kind, text } = fieldNames(module, t);
  return kind === "none" ? "" : `<p class="${kind}">${esc(text)}</p>`;
}

/** The newer release of a module, when npm named one and it is ahead of ours. */
function pendingUpdate(
  module: PanelModule,
  state: AppState,
): { readonly latest: string } | undefined {
  const known = state.updates[module.id];
  return known?.updateAvailable === true && known.latest !== null ? { latest: known.latest } : undefined;
}

/**
 * How to get the newer version, by how this one was installed.
 *
 * A container wins over the install kind: its filesystem is read-only, so
 * whatever put the package there, replacing it means a new image. Without a
 * known kind the checkout instructions are the safe ones — they change nothing
 * the operator did not already do by hand.
 */
function updateNotice(module: PanelModule, latest: string, state: AppState, t: Strings): string {
  if (state.container && state.moduleUpdates && state.updates[module.id]?.layer === true) {
    return (
      `<div class="update" data-update="${esc(module.id)}" data-install="layer">` +
      `<p>${esc(fmt(t.updateLayer, { a: latest }))}</p>` +
      `<span data-update-action="${esc(module.id)}">` +
      `<button class="primary narrow" data-update-run="${esc(module.id)}">${esc(t.updateButton)}</button>` +
      `<span class="verdict" data-update-note="${esc(module.id)}"></span></span></div>`
    );
  }
  const how = state.container
    ? `<p>${esc(state.moduleUpdates ? t.updateContainer : t.updateContainerOff)}</p>`
    : module.install === "npm"
      ? npmUpdate(module, state.updates[module.id], latest, t)
      : `<p>${esc(t.updateCheckout)}</p><p><code>git pull &amp;&amp; pnpm install &amp;&amp; pnpm -r build</code></p>`;
  return (
    `<div class="update" data-update="${esc(module.id)}" data-install="${esc(module.install ?? "checkout")}">` +
    how +
    `<p class="sub">${esc(t.updateRestart)}</p></div>`
  );
}

/**
 * What a connector whose site asked for a human check shows: why, and the one
 * button that starts it. The note beside it is always drawn for such a connector,
 * outside the notice, because passing the check removes the notice and the
 * message that says it worked has to outlive that redraw.
 */
function humanCheckNotice(module: PanelModule, t: Strings): string {
  if (module.humanCheck === undefined) return "";
  const id = esc(module.id);
  return (
    (module.humanCheckNeeded === true
      ? `<div class="update" data-human-check="${id}"><p>${esc(fmt(t.humanCheckNotice, { a: module.displayName }))}</p>` +
        `<button class="primary narrow" data-human-check-run="${id}">${esc(t.humanCheckButton)}</button></div>`
      : "") + `<span class="verdict" data-human-check-note="${id}"></span>`
  );
}

/**
 * A connector running from the module layer says which version, offers the way
 * back to the one earlier version the layer keeps (a discreet link, offered
 * only while the server lists one: it withdraws it a week after the update), and, for
 * a connector the layer alone holds, the way to remove it.
 */
function layerNotice(module: PanelModule, state: AppState, t: Strings): string {
  if (module.install !== "layer" || module.version === undefined) return "";
  const back =
    state.moduleUpdates && module.previousVersion !== undefined
      ? `<p class="rollback-offer" data-rollback-action="${esc(module.id)}">` +
        `<a href="#" class="textlink" data-rollback-run="${esc(module.id)}">${esc(fmt(t.rollbackLink, { a: module.version, b: module.previousVersion }))}</a>` +
        `<span class="verdict" data-rollback-note="${esc(module.id)}"></span></p>`
      : "";
  const remove =
    state.moduleUpdates && module.layerOnly === true
      ? `<span data-uninstall-action="${esc(module.id)}">` +
        `<button class="quiet narrow" data-uninstall-run="${esc(module.id)}">${esc(t.uninstallButton)}</button>` +
        `<span class="verdict" data-uninstall-note="${esc(module.id)}"></span></span>`
      : "";
  return `<div class="update" data-layer="${esc(module.id)}"><p>${esc(fmt(t.layerRunning, { a: module.version }))}</p>${back}${remove}</div>`;
}

/**
 * An npm install: a button when the server says what it would run, the manual
 * instruction when it will not run it itself (yarn), and the plain command
 * while the server's plan has not arrived.
 */
function npmUpdate(
  module: PanelModule,
  update: ModuleUpdate | undefined,
  latest: string,
  t: Strings,
): string {
  if (update?.manual !== undefined) return `<p><code>${esc(update.manual)}</code></p>`;
  if (update?.command === undefined) {
    return `<p>${esc(t.updateNpm)}</p><p><code>npm install ${esc(module.package ?? "")}@${esc(latest)}</code></p>`;
  }
  return (
    `<p>${esc(t.updateNpm)}</p><p><code>${esc(update.command)}</code></p>` +
    `<span data-update-action="${esc(module.id)}">` +
    `<button class="primary narrow" data-update-run="${esc(module.id)}">${esc(t.updateButton)}</button>` +
    `<span class="verdict" data-update-note="${esc(module.id)}"></span></span>`
  );
}

/**
 * Every account of a module, then the control that adds another.
 *
 * Accounts the operator has named but not stored anything for yet are drafts
 * kept by the page: an account exists once one credential is stored for it, so
 * until then it is only a form.
 */
function accounts(module: PanelModule, state: AppState, t: Strings): string {
  const drafts = (state.drafts[module.id] ?? []).filter(
    (name) => !module.accounts.some((account) => account.name === name),
  );
  const shown: PanelAccount[] = [
    ...module.accounts,
    ...drafts.map((name) => ({
      name,
      primary: false,
      credentials: module.credentials.map((field) => ({
        env: field.env,
        name: field.name,
        required: field.required,
        secret: field.secret,
        ...(field.setBy === undefined ? {} : { setBy: field.setBy }),
        set: false,
      })),
    })),
  ];
  const add = state.canStore
    ? `<div class="addaccount">` +
      `<input class="newname" data-new-account="${esc(module.id)}" maxlength="24" autocomplete="off"` +
      ` placeholder="${esc(t.newAccountName)}" aria-label="${esc(t.newAccountName)}">` +
      `<button class="quiet narrow" data-add-account="${esc(module.id)}">${esc(t.addAccount)}</button>` +
      `<span class="verdict" data-add-note="${esc(module.id)}"></span>` +
      `<p class="hint">${esc(t.accountNameHint)}</p></div>`
    : "";
  return shown.map((account) => accountSection(module, account, drafts.includes(account.name), state, t)).join("") + add;
}

function accountSection(
  module: PanelModule,
  account: PanelAccount,
  draft: boolean,
  state: AppState,
  t: Strings,
): string {
  const id = esc(module.id);
  const name = esc(account.name);
  // Connect wins when a connector declares both, as `pontix login` does.
  const viaSignIn = module.interactiveLogin !== true && module.oauth !== undefined;
  // When the login stores every field, it is the one way in: no Save, no boxes,
  // and no column repeating the same words on every row, but one line saying it.
  const loginOnly =
    (module.interactiveLogin === true || module.oauth !== undefined) &&
    account.credentials.length > 0 &&
    account.credentials.every((field) => field.setBy === "login");
  const setByLabel = viaSignIn ? fmt(t.setBySignIn, { a: module.displayName }) : t.setByConnect;
  const rows = account.credentials
    .map((field) => {
      const where = field.storedHere
        ? ` · ${esc(t.storedHere)}`
        : field.set
          ? ` · ${esc(t.inEnvironment)}`
          : "";
      // Never pre-filled, and the placeholder says what typing does rather than
      // showing dots. Dots read as a loaded password box, and the first thing
      // anybody does with one of those is press Save — which sends nothing,
      // because an untouched box is skipped on purpose.
      // A value the connector's login stores is never typed here: the login asks
      // for it or makes it, and a second place to enter it is a second answer.
      const box = loginOnly
        ? ""
        : field.setBy === "login"
        ? `<td class="hint">${esc(setByLabel)}</td>`
        : state.canStore
        ? `<td><input class="cred" data-module="${id}" data-account="${name}" data-field="${esc(field.name)}"` +
          ` type="${field.secret ? "password" : "text"}" autocomplete="off"` +
          ` placeholder="${esc(field.set ? t.replaceValue : t.enterValue)}"></td>`
        : "";
      return (
        `<tr><td class="env">${esc(field.env)}</td>` +
        `<td>${esc(field.required ? t.required : t.optional)}` +
        `${field.secret ? ` · ${esc(t.secret)}` : ""}</td>` +
        `<td class="${field.set ? "set" : "unset"}">${esc(field.set ? t.isSet : t.notSet)}${where}</td>` +
        `${box}</tr>`
      );
    })
    .join("");

  // Rename belongs to the primary and Remove to every other account; both only
  // where credentials can be written, which is where either would work.
  const manage = !state.canStore
    ? ""
    : account.primary && state.renaming === module.id
      ? `<input class="newname" data-rename-input="${id}" value="${name}" maxlength="24" autocomplete="off"` +
        ` aria-label="${esc(t.renamePrompt)}">` +
        `<button class="narrow" data-rename-save="${id}">${esc(t.renameSave)}</button>` +
        `<button class="quiet narrow" data-rename-cancel="${id}">${esc(t.renameCancel)}</button>`
      : account.primary
      ? `<button class="quiet narrow" data-rename="${id}" data-account="${name}">${esc(t.renameAccount)}</button>`
      : `<button class="quiet narrow" data-remove="${id}" data-account="${name}">${esc(t.removeAccount)}</button>`;

  const table =
    `<table><thead><tr><th>${esc(t.colVariable)}</th><th>${esc(t.colNeed)}</th>` +
    `<th>${esc(t.colState)}</th>${state.canStore && !loginOnly ? "<th></th>" : ""}</tr></thead>` +
    `<tbody>${rows}</tbody></table>`;
  // Nobody types these values, so their names are not what the page leads with:
  // one line says whether the account is connected, and the variables (still
  // what an environment file would set) wait behind a fold for whoever needs them.
  const connected = account.credentials.every((field) => !field.required || field.set);
  const body = loginOnly
    ? `<p class="login-state ${connected ? "set" : "unset"}">${esc(connected ? t.connected : t.notConnected)}</p>`
    : state.canStore
      ? typedBody(module, account, viaSignIn, setByLabel, t)
      : table;

  return (
    `<section class="account" data-account-section="${name}">` +
    `<p class="caption acct">${esc(t.account)} <span class="acctname">${name}</span>` +
    `${account.primary ? ` <span class="badge">${esc(t.primaryAccount)}</span>` : ""}${manage}</p>` +
    body +
    (state.canStore
      ? (loginOnly
          ? draft
            ? `<p class="hint">${esc(t.draftConnectHint)}</p>`
            : ""
          : `<p class="hint">${esc(draft ? t.draftHint : t.clearToForget)}</p>` +
            `<button class="primary narrow" data-save="${id}" data-account="${name}">${esc(t.saveCredentials)}</button>`) +
        // Offered beside Save rather than instead of it: what this does is log
        // in to somebody's real account, so it is pressed on purpose.
        `<button class="quiet narrow" data-check="${id}" data-account="${name}">${esc(t.checkNow)}</button>` +
        `<span class="verdict" data-verdict="${id}" data-account="${name}"></span>` +
        // Decided by the declaration alone. Shown before a client id is stored
        // on purpose: pressing it then says which field is missing, where a
        // button that appeared later would say nothing.
        (module.interactiveLogin === true
          ? `<button class="${loginOnly && !connected ? "primary" : "quiet"} narrow" data-connect="${id}" data-account="${name}">` +
            `${esc(fmt(loginOnly && connected ? t.reconnectButton : t.signInWith, { a: module.displayName }))}</button>` +
            `<span class="verdict" data-connect-note="${id}" data-account="${name}"></span>` +
            `<div class="steps hidden" data-steps="${id}" data-account="${name}"></div>`
          : "") +
        (module.oauth === undefined
          ? ""
          : // A custom-scheme redirect cannot come back to this page, so the
            // panel host runs the CLI login; an HTTP redirect is this page's.
            `<button class="${loginOnly && viaSignIn && !connected ? "primary" : "quiet"} narrow" data-${module.oauth.redirectUri === undefined ? "signin" : "login"}="${id}" data-account="${name}">` +
            `${esc(fmt(t.signInWith, { a: module.displayName }))}</button>` +
            `<span class="verdict" data-signin-note="${id}" data-account="${name}"></span>` +
            (module.oauth.redirectUri === undefined ? "" : `<p class="hint">${esc(t.loginHint)}</p>`))
      : `<p class="hint">${esc(t.noStore)}</p>`) +
    `</section>`
  );
}

/**
 * An account a person types values into. It leads with whether anything is
 * still missing and asks only for what the connector needs, by a name a person
 * reads; optional overrides and the environment variable names, which matter to
 * whoever writes an environment file, wait behind a fold. The boxes inside the
 * fold are the same boxes Save reads, so nothing changes in how values are kept.
 */
function typedBody(
  module: PanelModule,
  account: PanelAccount,
  viaSignIn: boolean,
  setByLabel: string,
  t: Strings,
): string {
  const id = esc(module.id);
  const name = esc(account.name);
  const label = (field: PanelAccount["credentials"][number]): string => fieldLabel(field.name, t);
  const where = (field: PanelAccount["credentials"][number]): string =>
    field.storedHere ? ` · ${esc(t.storedHere)}` : field.set ? ` · ${esc(t.inEnvironment)}` : "";
  const stateCell = (field: PanelAccount["credentials"][number]): string =>
    `<td class="${field.set ? "set" : "unset"}">${esc(field.set ? t.isSet : t.notSet)}${where(field)}</td>`;
  const box = (field: PanelAccount["credentials"][number]): string =>
    field.setBy === "login"
      ? `<td class="hint">${esc(setByLabel)}</td>`
      : `<td><input class="cred" data-module="${id}" data-account="${name}" data-field="${esc(field.name)}"` +
        ` type="${field.secret ? "password" : "text"}" autocomplete="off"` +
        ` aria-label="${esc(label(field))}"` +
        ` placeholder="${esc(field.set ? t.replaceValue : t.enterValue)}"></td>`;

  const typed = account.credentials.filter((field) => field.setBy !== "login");
  const main = typed.filter((field) => field.required);
  const extra = typed.filter((field) => !field.required);

  const missing = main.filter((field) => !field.set).map(label);
  const loginMissing = account.credentials.some(
    (field) => field.setBy === "login" && field.required && !field.set,
  );
  const ready = missing.length === 0 && !loginMissing;
  const line =
    missing.length > 0
      ? fmt(t.missingFields, { a: missing.join(", ") })
      : loginMissing
        ? viaSignIn
          ? fmt(t.missingSignIn, { a: module.displayName })
          : t.missingConnect
        : t.fieldsComplete;

  const mainTable =
    main.length === 0
      ? ""
      : `<table><thead><tr><th>${esc(t.colField)}</th><th>${esc(t.colState)}</th><th></th></tr></thead><tbody>` +
        main.map((field) => `<tr><td>${esc(label(field))}</td>${stateCell(field)}${box(field)}</tr>`).join("") +
        `</tbody></table>`;
  const extraTable =
    extra.length === 0
      ? ""
      : `<table><thead><tr><th>${esc(t.colField)}</th><th>${esc(t.colState)}</th><th></th></tr></thead><tbody>` +
        extra
          .map((field) => `<tr><td>${esc(label(field))}</td>${stateCell(field)}${box(field)}</tr>`)
          .join("") +
        `</tbody></table>`;

  return (
    `<p class="login-state ${ready ? "set" : "unset"}">${esc(line)}</p>` +
    mainTable +
    (extra.length === 0
      ? ""
      : `<details class="tech"><summary>${esc(t.moreOptions)}</summary>${extraTable}</details>`)
  );
}

/** A field's name as a person reads it: a known word in the page's language, or the key spelled out. */
function fieldLabel(key: string, t: Strings): string {
  const known = t.fieldLabels[key];
  if (known !== undefined) return known;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The operator's say over one tool that returns other people's data.
 *
 * Revoke only when the agreement still covers what the tool declares: a stale
 * one is offered as Allow again, because agreeing is what it is waiting for.
 */
function consentControl(id: string, tool: PanelModule["tools"][number], t: Strings): string {
  if (tool.consentKey === undefined) return "";
  const allowed = tool.consent === "allowed";
  const state =
    tool.consent === "allowed" ? t.consentAllowed : tool.consent === "stale" ? t.consentStale : "";
  return (
    `<br><span class="consent">${state === "" ? "" : `<span class="others">${esc(state)}</span> `}` +
    `<button class="quiet narrow" data-consent="${esc(id)}" data-tool="${esc(tool.consentKey)}" ` +
    `data-allow="${allowed ? "0" : "1"}">${esc(allowed ? t.consentRevoke : t.consentAllow)}</button></span>`
  );
}

function tools(module: PanelModule, state: AppState, t: Strings): string {
  // A panel that does not send the rules (an older one) gets the table it always had.
  const withAccess = module.permissions !== undefined;
  const rows = module.tools
    .map((tool) => {
      const others =
        tool.thirdPartyData !== undefined && tool.thirdPartyData.length > 0
          ? `<br><span class="others">${esc(t.othersData)}: ${esc(tool.thirdPartyData.join(", "))}</span>` +
            consentControl(module.id, tool, t)
          : "";
      // The adapter's first sentence. It is written for a model and is the only
      // description there is, so shortening it here beats a second field that
      // would drift out of step with it. The whole text stays on hover.
      const whole = describes(tool, state.locale);
      return (
        `<tr><td class="tool">${esc(tool.name)}</td>` +
        `<td>${esc(tool.readOnly ? t.readOnly : t.writes)}${others}</td>` +
        (withAccess ? accessCell(module, tool, state) : "") +
        `<td class="what" title="${esc(whole)}">${esc(summarise(whole))}</td></tr>`
      );
    })
    .join("");

  // The tools are named, not implied. A note under the whole table reads as if
  // it covered every row in it, so on a connector where one tool of four
  // returns somebody else's data it is three false warnings and one true one
  // diluted by them.
  const marked = module.tools.filter(
    (tool) => tool.thirdPartyData !== undefined && tool.thirdPartyData.length > 0,
  );
  const note =
    marked.length === 0
      ? ""
      : `<p class="note">${esc(
          fmt(t.othersDataWhy, { a: marked.map((tool) => tool.name).join(", ") }),
        )}</p>`;

  return (
    `<p class="caption">${esc(t.tools)}</p>` +
    permissionsToolbar(module, state) +
    `<div class="scroll"><table class="tools"><thead><tr><th>${esc(t.colTool)}</th>` +
    `<th>${esc(t.colPermissions)}</th>${withAccess ? `<th>${esc(t.permissions.colAccess)}</th>` : ""}<th>${esc(t.colWhat)}</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div>${note}` +
    rulesList(module, state)
  );
}
