import type { PanelModule } from "../contract.js";
import { describes, esc, mark, statusOf, summarise } from "../format.js";
import { format as fmt, type Strings } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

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

  if (added.length === 0) {
    return (
      `<div class="bar"><h1>${esc(t.modulesTitle)}</h1></div>` +
      `<p class="sub">${esc(t.modulesSub)}</p>` +
      `<p class="empty">${esc(t.modulesEmpty)}</p>`
    );
  }

  return (
    `<div class="bar"><h1>${esc(t.modulesTitle)}</h1>` +
    `<div class="summary"><span class="lamp ${ready > 0 ? "live" : "dark"}"></span>` +
    `${esc(fmt(t.modulesReadyOf, { a: ready, b: added.length }))}</div></div>` +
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

  return (
    `<article class="row${module.enabled ? "" : " off"}" data-id="${esc(module.id)}">` +
    `<div class="head">` +
    mark(module.id, module.displayName, brandOf(state, module.id), state.icons) +
    `<span><span class="id">${esc(module.id)}</span> ` +
    `<span class="name">${esc(module.displayName)} · ${esc(module.sourceKind)}</span></span>` +
    `<span class="state">` +
    (module.verifiedAt === undefined
      ? `<span class="unconfirmed" title="${esc(t.unverifiedWhy)}">${esc(t.unverified)}</span> `
      : "") +
    `<span class="lamp ${status.cls}"></span>${esc(status.text)}</span>` +
    `<label class="switch" aria-label="${esc(fmt(t.enableAria, { a: module.id }))}">` +
    `<input type="checkbox"${module.enabled ? " checked" : ""}>` +
    `<span class="track"></span><span class="knob"></span></label>` +
    `</div>` +
    `<div class="body">` +
    (module.enabled && missing.length > 0
      ? `<p class="note">${esc(
          fmt(t.notConfigured, { a: missing.map((field) => field.env).join(", ") }),
        )}</p>`
      : "") +
    `<p class="${module.verifiedAt === undefined ? "note" : "sub"}">` +
    esc(
      module.verifiedAt === undefined
        ? t.unverifiedWhy
        : fmt(t.verified, { a: module.verifiedAt }),
    ) +
    `</p>` +
    credentials(module, state, t) +
    tools(module, state, t) +
    `</div></article>`
  );
}

function credentials(module: PanelModule, state: AppState, t: Strings): string {
  const rows = module.credentials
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
      const box = state.canStore
        ? `<td><input class="cred" data-module="${esc(module.id)}" data-field="${esc(field.name)}"` +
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

  return (
    `<p class="caption">${esc(t.environment)}</p>` +
    `<table><thead><tr><th>${esc(t.colVariable)}</th><th>${esc(t.colNeed)}</th>` +
    `<th>${esc(t.colState)}</th>${state.canStore ? "<th></th>" : ""}</tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    (state.canStore
      ? `<p class="hint">${esc(t.clearToForget)}</p>` +
        `<button class="primary narrow" data-save="${esc(module.id)}">${esc(t.saveCredentials)}</button>` +
        // Offered beside Save rather than instead of it: what this does is log
        // in to somebody's real account, so it is pressed on purpose.
        `<button class="quiet narrow" data-check="${esc(module.id)}">${esc(t.checkNow)}</button>` +
        `<span class="verdict" data-verdict="${esc(module.id)}"></span>` +
        // Decided by the declaration alone. Shown before a client id is stored
        // on purpose: pressing it then says which field is missing, where a
        // button that appeared later would say nothing.
        (module.oauth === undefined
          ? ""
          : // A custom-scheme redirect cannot come back to this page, so the
            // panel host runs the CLI login; an HTTP redirect is this page's.
            `<button class="quiet narrow" data-${module.oauth.redirectUri === undefined ? "signin" : "login"}="${esc(module.id)}">` +
            `${esc(fmt(t.signInWith, { a: module.displayName }))}</button>` +
            `<span class="verdict" data-signin-note="${esc(module.id)}"></span>` +
            (module.oauth.redirectUri === undefined ? "" : `<p class="hint">${esc(t.loginHint)}</p>`))
      : `<p class="hint">${esc(t.noStore)}</p>`)
  );
}

function tools(module: PanelModule, state: AppState, t: Strings): string {
  const rows = module.tools
    .map((tool) => {
      const others =
        tool.thirdPartyData !== undefined && tool.thirdPartyData.length > 0
          ? `<br><span class="others">${esc(t.othersData)}: ${esc(tool.thirdPartyData.join(", "))}</span>`
          : "";
      // The adapter's first sentence. It is written for a model and is the only
      // description there is, so shortening it here beats a second field that
      // would drift out of step with it. The whole text stays on hover.
      const whole = describes(tool, state.locale);
      return (
        `<tr><td class="tool">${esc(tool.name)}</td>` +
        `<td>${esc(tool.readOnly ? t.readOnly : t.writes)}${others}</td>` +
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
    `<table class="tools"><thead><tr><th>${esc(t.colTool)}</th>` +
    `<th>${esc(t.colPermissions)}</th><th>${esc(t.colWhat)}</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>${note}`
  );
}
