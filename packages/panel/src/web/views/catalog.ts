import type { InstallDescriptor } from "../contract.js";
import type { Locale } from "../i18n.js";
import { categoryLabel, esc, mark } from "../format.js";
import type { Strings } from "../i18n.js";
import { stringsFor, type AppState } from "../state.js";

/**
 * One row of the catalogue.
 *
 * A union rather than one shape with optional fields, because the difference is
 * the whole point: an installed connector can be added or removed, and one that
 * is only known about carries a state and no action. An Add button for
 * something that cannot be added would be a lie, and a union makes writing one
 * a type error rather than a judgement call.
 */
type Row =
  | {
      readonly kind: "installed";
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly action: "add" | "remove";
      readonly version?: string;
      readonly description?: string;
    }
  | {
      readonly kind: "known";
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly brand?: Readonly<Record<string, string>>;
      readonly status: "statusInstallable" | "statusPlanned";
      readonly command?: string;
      readonly version?: string;
      readonly description?: string;
      readonly install?: InstallDescriptor;
      /** Installed from this page a moment ago, and waiting for a restart. */
      readonly restartPending: boolean;
    };

/** The three groups, in the order they are shown: what is on, what could be, what is not built. */
export type Group = "added" | "available" | "planned";
const GROUPS: readonly Group[] = ["added", "available", "planned"];

/** Id of the part that re-renders on every keystroke; the input above it never does. */
export const CATALOG_RESULTS_ID = "catalog-results";

/** Every connector, installed or not, as tiles that can be searched and narrowed by category. */
export function catalogView(state: AppState): string {
  const t = stringsFor(state);
  const rows = allRows(state);
  const categories = new Set(rows.map(categoryOf));

  return (
    `<div class="bar"><h1>${esc(t.catalogTitle)}</h1>` +
    `<div class="summary">${rows.length} · ${categories.size} ` +
    `${esc(categories.size === 1 ? t.categoryOne : t.categoryMany)}</div>` +
    `</div><p class="sub">${esc(t.catalogSub)}</p>` +
    // Discreet on purpose: the bundled list is a fine answer, only a stale one.
    (state.registry === "offline" ? `<p class="sub" data-registry="offline">${esc(t.catalogOffline)}</p>` : "") +
    `<div class="csearch"><label for="catalog-search">${esc(t.catalogSearch)}</label>` +
    `<input id="catalog-search" type="search" autocomplete="off" spellcheck="false" ` +
    `placeholder="${esc(t.catalogSearchPlaceholder)}" value="${esc(state.catalogQuery)}"></div>` +
    `<div id="${CATALOG_RESULTS_ID}">${catalogResults(state)}</div>` +
    `<p class="sub foot">${esc(t.catalogFoot)}</p>`
  );
}

/**
 * The chips and the tiles, which are all that a keystroke or a chip click changes.
 *
 * Split from the view so the page can redraw only this and leave the search box
 * alone: replacing the input would drop its focus and caret mid-word.
 */
export function catalogResults(state: AppState): string {
  const t = stringsFor(state);
  const rows = allRows(state);
  const searched = rows.filter((row) => matches(row, state.catalogQuery, t));
  const active = activeCategory(rows, state);
  const shown = active === null ? searched : searched.filter((row) => categoryOf(row) === active);

  const body =
    shown.length === 0
      ? `<div class="cempty" data-empty><p>${esc(t.catalogEmpty)}</p><p>${esc(t.catalogEmptyHint)}</p></div>`
      : groupsOf(shown)
          .map(([group, members]) => groupMarkup(group, members, state, t))
          .join("");
  return chips(rows, searched, active, t) + body;
}

/**
 * The chosen category, unless it has since left the list (an uninstall, a
 * refreshed registry): a pressed chip that does not exist would filter
 * everything out with nothing to un-press, so it reads as All.
 */
function activeCategory(rows: readonly Row[], state: AppState): string | null {
  return state.catalogCategory !== null && rows.some((row) => categoryOf(row) === state.catalogCategory)
    ? state.catalogCategory
    : null;
}

function categoryOf(row: Row): string {
  return row.category || "other";
}

/** Case-insensitive substring over what a person would type: id, name, category and the description as shown. */
function matches(row: Row, query: string, t: Strings): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  return [row.id, row.name, categoryLabel(t, categoryOf(row)), row.description ?? ""].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

/**
 * Counts follow the search but not the chosen category: a chip that shows how
 * many a click would leave is only true if the other chips do not move with it.
 * The chips themselves come from every row, so one does not vanish mid-search.
 */
function chips(all: readonly Row[], searched: readonly Row[], active: string | null, t: Strings): string {
  const counts = new Map<string, number>();
  for (const row of searched) counts.set(categoryOf(row), (counts.get(categoryOf(row)) ?? 0) + 1);
  const present = [...new Set(all.map(categoryOf))].sort((a, b) => a.localeCompare(b));

  const chip = (value: string | null, label: string, count: number): string =>
    `<button type="button" class="cchip" data-cat-filter="${value === null ? "" : esc(value)}" ` +
    `aria-pressed="${active === value}">${esc(label)}<span class="n">${count}</span></button>`;

  return (
    `<div class="cchips" role="group" aria-label="${esc(t.catalogFilterBy)}">` +
    chip(null, t.catalogAll, searched.length) +
    present.map((category) => chip(category, categoryLabel(t, category), counts.get(category) ?? 0)).join("") +
    `</div>`
  );
}

function groupOf(row: Row): Group {
  if (row.kind === "installed") return row.action === "remove" ? "added" : "available";
  return row.status === "statusPlanned" ? "planned" : "available";
}

/** Empty groups are left out, and each keeps its rows in the order they arrived. */
function groupsOf(rows: readonly Row[]): readonly [Group, readonly Row[]][] {
  return GROUPS.map((group): [Group, readonly Row[]] => [group, rows.filter((row) => groupOf(row) === group)]).filter(
    ([, members]) => members.length > 0,
  );
}

function groupMarkup(group: Group, members: readonly Row[], state: AppState, t: Strings): string {
  const title = group === "added" ? t.catalogGroupAdded : group === "available" ? t.catalogGroupAvailable : t.catalogGroupPlanned;
  return (
    `<section class="cgroup" data-group="${group}"><h2 class="cgroup-h">${esc(title)}` +
    `<span class="n">${members.length}</span></h2>` +
    `<div class="cgrid">${members.map((row) => entry(row, group, state, t)).join("")}</div></section>`
  );
}

function allRows(state: AppState): readonly Row[] {
  const installed: Row[] = state.modules.map((module) => {
    const registry = state.catalog.find((entry) => entry.id === module.id);
    const description = chooseDescription(
      [module.descriptions, registry?.descriptions],
      [module.description, registry?.description],
      state.locale,
    );
    return {
      kind: "installed",
      id: module.id,
      name: module.displayName,
      category: module.category,
      action: module.enabled ? "remove" : "add",
      // Its own package's text first; the registry's only when inspect did not give one.
      ...(description === undefined ? {} : { description }),
      ...(module.version === undefined ? {} : { version: module.version }),
    };
  });

  // An installed connector already has its own row above; listing it again
  // here would offer to install what is installed.
  const known: Row[] = state.catalog.filter((entry) => entry.installed !== true).map((entry) => ({
    kind: "known",
    id: entry.id,
    name: entry.name,
    category: entry.category,
    ...(entry.brand === undefined ? {} : { brand: entry.brand }),
    // Two states, and the difference matters: one is a single command away, the
    // other has no adapter at all.
    status: entry.status === "installable" ? "statusInstallable" : "statusPlanned",
    ...(entry.status === "installable" && entry.package !== undefined
      ? { command: `pnpm add ${entry.package}` }
      : {}),
    ...(entry.version === undefined ? {} : { version: entry.version }),
    ...optional(chooseDescription([entry.descriptions], [entry.description], state.locale)),
    ...(entry.install === undefined ? {} : { install: entry.install }),
    restartPending: state.installedNow.includes(entry.id),
  }));

  // A catalogue id that has since been packaged appears once, as installed —
  // which is why the installed ones come first.
  const seen = new Set<string>();
  return [...installed, ...known].filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

function entry(row: Row, group: Group, state: AppState, t: Strings): string {
  const art = mark(
    row.id,
    row.name,
    row.kind === "known" ? row.brand : brandFor(state, row.id),
    state.icons,
  );

  const trailing = row.kind === "installed" ? installedAction(row, t) : knownStatus(row, state, t);
  const meta = [categoryLabel(t, categoryOf(row)), row.version === undefined ? "" : `v${row.version}`]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    `<article class="ctile" data-id="${esc(row.id)}"><div class="ctile-top">${art}` +
    `<span class="ctile-names"><span class="id">${esc(row.id)}</span> <span class="name">${esc(row.name)}</span></span>` +
    (group === "added" ? `<span class="pill live">${esc(t.catalogActive)}</span>` : "") +
    `</div>` +
    (row.description === undefined ? "" : `<p class="ctile-desc">${esc(row.description)}</p>`) +
    `<div class="ctile-foot"><span class="meta">${esc(meta)}</span>${trailing}</div></article>`
  );
}

function installedAction(row: Extract<Row, { kind: "installed" }>, t: Strings): string {
  return (
    `<button class="act ${row.action}" data-add="${row.action === "add" ? "1" : "0"}">` +
    `${esc(row.action === "add" ? t.catalogAdd : t.catalogRemove)}</button>`
  );
}

/**
 * What a connector that is not installed offers, by what the server says can be
 * done about it. The button exists only for `button` and `layer`, the two the
 * panel runs itself: the other kinds are instructions, because it will not.
 */
function knownStatus(row: Extract<Row, { kind: "known" }>, state: AppState, t: Strings): string {
  if (row.restartPending) return `<span class="pill">${esc(t.catalogInstalledRestart)}</span>`;
  const install = row.install;
  if (install === undefined) {
    return (
      `<span class="pill">${esc(t[row.status])}` +
      `${row.command === undefined ? "" : ` <code>${esc(row.command)}</code>`}</span>`
    );
  }
  switch (install.kind) {
    case "button":
      return installBox(row.id, install.command, t.catalogInstallRuns, state, t);
    case "layer":
      return installBox(row.id, `${install.package}@${install.version}`, t.catalogInstallLayer, state, t);
    case "image":
      return `<span class="inst"><span class="pill">${esc(t.catalogImage)}</span><code>${esc(install.command)}</code></span>`;
    case "manual":
      return (
        `<span class="inst"><span class="pill">${esc(install.message ?? t.catalogManual)}</span>` +
        `${install.command === undefined ? "" : `<code>${esc(install.command)}</code>`}</span>`
      );
  }
}

/** The Install button with what it will do beside it, and the note for a failed attempt. */
function installBox(id: string, what: string, tooltip: string, state: AppState, t: Strings): string {
  const running = state.catalogInstalling.includes(id);
  return (
    `<span class="inst" data-install-box="${esc(id)}">` +
    `<code title="${esc(tooltip)} ${esc(what)}">${esc(what)}</code>` +
    (running
      ? `<button class="primary narrow" data-install-run="${esc(id)}" disabled>${esc(t.catalogInstalling)}</button>`
      : `<button class="primary narrow" data-install-run="${esc(id)}">${esc(t.catalogInstall)}</button>`) +
    failureNote(id, state, t) +
    `</span>`
  );
}

/** The note beside Install: empty until an install fails, then what went wrong and what it printed. */
function failureNote(id: string, state: AppState, t: Strings): string {
  const failure = state.catalogFailures[id];
  if (failure === undefined) return `<span class="verdict" data-install-note="${esc(id)}"></span>`;
  return (
    `<span class="verdict bad" data-install-note="${esc(id)}">${esc(`${t.catalogInstallFailed} ${failure.message}`)}` +
    (failure.output === undefined
      ? ""
      : `<details><summary>${esc(t.catalogOutput)}</summary><pre>${esc(failure.output)}</pre></details>`) +
    `</span>`
  );
}

/** An installed connector's colours still come from the registry. See modules.ts. */
function brandFor(state: AppState, id: string): Readonly<Record<string, string>> | undefined {
  return state.catalog.find((entry) => entry.id === id)?.brand;
}

function optional(description: string | undefined): { readonly description?: string } {
  return description === undefined ? {} : { description };
}

/**
 * The sentence a tile shows, so that search matches exactly that text.
 *
 * Localized sentences win, installed module before registry, the panel's
 * language before English; only then the package descriptions (module before
 * registry), which are written for npm and go through `tileDescription`.
 */
export function chooseDescription(
  localized: readonly (Readonly<Record<string, string>> | undefined)[],
  packaged: readonly (string | undefined)[],
  locale: Locale,
): string | undefined {
  for (const source of localized) {
    const text = source?.[locale] ?? source?.["en"];
    if (text !== undefined) return text;
  }
  const fallback = packaged.find((text) => text !== undefined);
  return fallback === undefined ? undefined : tileDescription(fallback);
}

/**
 * A package description as a tile shows it. Official adapters open with
 * "Pontix connector for <Service>: ", which repeats the tile's own name and
 * would spend half of its two lines.
 */
export function tileDescription(description: string): string {
  const rest = description.replace(/^pontix connector for [^:]{1,60}:\s*/i, "");
  return rest === "" ? description : rest.charAt(0).toUpperCase() + rest.slice(1);
}
