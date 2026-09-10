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
    }
  | {
      readonly kind: "known";
      readonly id: string;
      readonly name: string;
      readonly category: string;
      readonly brand?: Readonly<Record<string, string>>;
      readonly status: "statusInstallable" | "statusPlanned";
      readonly command?: string;
    };

/** Every connector, installed or not, grouped by what kind of service it is. */
export function catalogView(state: AppState): string {
  const t = stringsFor(state);
  const rows = allRows(state);
  const grouped = byCategory(rows);

  return (
    `<div class="bar"><h1>${esc(t.catalogTitle)}</h1>` +
    `<div class="summary">${rows.length} · ${grouped.length} ` +
    `${esc(grouped.length === 1 ? t.categoryOne : t.categoryMany)}</div>` +
    `</div><p class="sub">${esc(t.catalogSub)}</p>` +
    grouped
      .map(
        ([category, members]) =>
          `<p class="caption group">${esc(categoryLabel(t, category))}` +
          `<span class="count">${members.length}</span></p>` +
          members.map((row) => entry(row, state, t)).join(""),
      )
      .join("") +
    `<p class="sub" style="margin-top:1.8rem">${esc(t.catalogFoot)}</p>`
  );
}

function allRows(state: AppState): readonly Row[] {
  const installed: Row[] = state.modules.map((module) => ({
    kind: "installed",
    id: module.id,
    name: module.displayName,
    category: module.category,
    action: module.enabled ? "remove" : "add",
  }));

  const known: Row[] = state.catalog.map((entry) => ({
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

/**
 * Grouped by category rather than listed flat.
 *
 * This is the list that grows one connector at a time, and a category is the
 * first thing you look for when deciding what is missing.
 */
function byCategory(rows: readonly Row[]): readonly [string, readonly Row[]][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.category || "other";
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [row]);
    else bucket.push(row);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function entry(row: Row, state: AppState, t: Strings): string {
  const art = mark(
    row.id,
    row.name,
    row.kind === "known" ? row.brand : brandFor(state, row.id),
    state.icons,
  );

  const trailing =
    row.kind === "installed"
      ? `<button class="act ${row.action}" data-add="${row.action === "add" ? "1" : "0"}">` +
        `${esc(row.action === "add" ? t.catalogAdd : t.catalogRemove)}</button>`
      : `<span class="pill">${esc(t[row.status])}` +
        `${row.command === undefined ? "" : ` <code>${esc(row.command)}</code>`}</span>`;

  return (
    `<div class="cat" data-id="${esc(row.id)}">${art}` +
    `<span><span class="id">${esc(row.id)}</span> <span class="name">${esc(row.name)}</span></span>` +
    `${trailing}</div>`
  );
}

/** An installed connector's colours still come from the registry. See modules.ts. */
function brandFor(state: AppState, id: string): Readonly<Record<string, string>> | undefined {
  return state.catalog.find((entry) => entry.id === id)?.brand;
}
