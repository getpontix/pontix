import type { ConnectionSignal, PanelModule } from "./contract.js";
import { esc, mark } from "./format.js";
import { format as fmt, LOCALES, STRINGS, type Strings } from "./i18n.js";
import { GUIDE_SUGGESTIONS, type SuggestedId } from "./guide-suggestions.js";
import type { AppState } from "./state.js";

/**
 * The first-run guide: its state and the markup of its frame and of step 1.
 *
 * Everything here is a function of the state, so it runs in node. The flow
 * (what a press does) is in `guide-controller.ts`; the page only wires events.
 */

const stringsFor = (state: Pick<AppState, "locale">): Strings => STRINGS[state.locale];

export type GuideStep = 1 | 2;

/** Where one connector is in the install run. */
export type Phase = "waiting" | "installing" | "enabling" | "done" | "restart" | "failed";

export interface Progress {
  readonly phase: Phase;
  /** Which half failed, so a retry does not repeat the half that worked. */
  readonly stage?: "install" | "enable";
  /** A code for `errorText`, kept as a code so a language switch re-words it. */
  readonly error?: string;
}

/** What the page believes about an AI client connecting, from the polls since step 2 opened. */
export type Connection =
  /** Nothing read yet: the first answer is what later ones are compared with. */
  | { readonly status: "unknown" }
  | { readonly status: "waiting"; readonly baseline: number | null }
  | { readonly status: "connected"; readonly client?: string }
  /**
   * The server does not report connections (yet): the page says nothing either
   * way. The baseline is kept, so a client that connects before the next good
   * answer still counts as new.
   */
  | { readonly status: "unsupported"; readonly baseline: number | null };

export interface GuideState {
  /** Whether the guide is on screen. */
  active: boolean;
  step: GuideStep;
  /** Ticked suggestions. Nothing is ticked until the person ticks it. */
  selected: readonly string[];
  progress: Readonly<Record<string, Progress>>;
  /** Whether an install run is going. */
  running: boolean;
  connection: Connection;
}

export const STEPS = 2;

export function emptyGuide(): GuideState {
  return { active: false, step: 1, selected: [], progress: {}, running: false, connection: { status: "unknown" } };
}

// -- the signal --------------------------------------------------------------

/**
 * What a poll means, given what the page already believed.
 *
 * The first answer after the step opens only sets the baseline: a client that
 * connected earlier must not read as one that connected now. After that, a
 * `lastAt` later than the baseline is a client that completed the handshake
 * since the step opened. A server that does not report it is never "waiting":
 * that would promise a signal nothing can send.
 */
export function nextConnection(before: Connection, answer: ConnectionSignal): Connection {
  if (before.status === "connected") return before;
  // With nothing read before, no connection had been reported when the step
  // opened, so any one reported later is new.
  if (!answer.supported) return { status: "unsupported", baseline: before.status === "unknown" ? null : before.baseline };
  if (before.status === "unknown") {
    return { status: "waiting", baseline: answer.lastAt ?? null };
  }
  if (answer.lastAt !== undefined && (before.baseline === null || answer.lastAt > before.baseline)) {
    return { status: "connected", ...(answer.client === undefined ? {} : { client: answer.client }) };
  }
  return { status: "waiting", baseline: before.baseline };
}

// -- the rows ----------------------------------------------------------------

export type RowAction = "install" | "enable";

export interface Row {
  readonly id: SuggestedId;
  readonly name: string;
  readonly brand: Readonly<Record<string, string>> | undefined;
  /** What a tick would do; absent when nothing can be done about this one. */
  readonly action?: RowAction;
  /** Why there is nothing to tick, or what the state is. */
  readonly note?: "rowInstalled" | "rowOff" | "rowUnfit" | "rowManual" | "rowOffline" | "rowMissing";
}

type Context = Pick<AppState, "catalog" | "modules" | "registry" | "icons">;

/** One row per suggestion, from what the panel already knows: nothing is fetched here. */
export function suggestionRows(state: Context): readonly Row[] {
  return GUIDE_SUGGESTIONS.map((id): Row => {
    const item = state.catalog.find((entry) => entry.id === id);
    const installed: PanelModule | undefined = state.modules.find((module) => module.id === id);
    const name = installed?.displayName ?? item?.name ?? id;
    const brand = item?.brand;
    if (installed !== undefined) {
      return installed.enabled
        ? { id, name, brand, note: "rowInstalled" }
        : { id, name, brand, action: "enable", note: "rowOff" };
    }
    // Offline wins over the descriptor: the bundled list has no way to install.
    if (state.registry === "offline") return { id, name, brand, note: "rowOffline" };
    const install = item?.install;
    if (install === undefined) return { id, name, brand, note: "rowMissing" };
    switch (install.kind) {
      case "button":
      case "layer":
        return { id, name, brand, action: "install" };
      case "unfit":
        return { id, name, brand, note: "rowUnfit" };
      case "manual":
        return { id, name, brand, note: "rowManual" };
    }
  });
}

/** Whether the guide has any connector it could install at all. */
export function catalogOffline(state: Pick<AppState, "registry">): boolean {
  return state.registry === "offline";
}

/** The ticks that can still do something: a connector that became unavailable cannot stay ticked. */
export function actionableSelection(state: Context, selected: readonly string[]): readonly string[] {
  const doable = new Set(suggestionRows(state).filter((row) => row.action !== undefined).map((row) => row.id as string));
  return selected.filter((id) => doable.has(id));
}

/** The ticks no run has tried yet: what Install would do. A failed one has its own retry instead. */
export function pendingSelection(state: Pick<AppState, "catalog" | "modules" | "registry" | "icons" | "guide">): readonly string[] {
  return actionableSelection(state, state.guide.selected).filter((id) => state.guide.progress[id] === undefined);
}

// -- words -------------------------------------------------------------------

/** A failure code in plain words: this guide's own sentence, a module-layer refusal, or the generic one. */
export function errorText(t: Strings, code: string | undefined): string {
  const own = t.guide.errors;
  if (code !== undefined && Object.hasOwn(own, code)) return own[code as keyof typeof own];
  if (code !== undefined && Object.hasOwn(t.layerRefusals, code)) return t.layerRefusals[code] ?? own.other;
  return own.other;
}

function statusText(row: Row, progress: Progress | undefined, t: Strings): { readonly text: string; readonly tone: "" | "ok" | "bad" } {
  switch (progress?.phase) {
    case "waiting":
      return { text: t.guide.statusWaiting, tone: "" };
    case "installing":
      return { text: t.guide.statusInstalling, tone: "" };
    case "enabling":
      return { text: t.guide.statusEnabling, tone: "" };
    case "done":
      return { text: t.guide.statusDone, tone: "ok" };
    case "restart":
      return { text: t.guide.statusRestart, tone: "ok" };
    case "failed":
      return { text: fmt(t.guide.statusFailed, { a: errorText(t, progress.error) }), tone: "bad" };
    case undefined:
      return { text: row.note === undefined ? "" : t.guide[row.note], tone: "" };
  }
}

/** The line a screen reader hears for a change in one row. */
export function announceFor(t: Strings, name: string, progress: Progress): string {
  switch (progress.phase) {
    case "installing":
    case "enabling":
      return fmt(t.guide.announceInstalling, { a: name });
    case "done":
      return fmt(t.guide.announceDone, { a: name });
    case "restart":
      return fmt(t.guide.announceRestart, { a: name });
    case "failed":
      // "Could not be installed" would be false when only turning it on failed.
      return progress.stage === "enable"
        ? `${name}: ${errorText(t, progress.error)}`
        : `${fmt(t.guide.announceFailed, { a: name })} ${errorText(t, progress.error)}`;
    case "waiting":
      return "";
  }
}

// -- markup ------------------------------------------------------------------

/** Ids the page moves focus to. */
export const GUIDE_HEADING = "guide-step-title";

/** The language choice and Skip, which are on every step. */
export function guideTools(state: AppState): string {
  const t = stringsFor(state);
  const options = LOCALES.map(
    (code) => `<option value="${code}"${code === state.locale ? " selected" : ""}>${esc(STRINGS[code].nativeName)}</option>`,
  ).join("");
  return (
    `<label class="lang" for="guideLang"><span>${esc(t.guide.language)}</span><select id="guideLang">${options}</select></label>` +
    `<button type="button" class="quiet" data-guide-skip aria-label="${esc(t.guide.skipLabel)}">${esc(t.guide.skip)}</button>`
  );
}

/** The title, the one sentence about Pontix and the step, then what the step holds. */
export function guideFrame(state: AppState, step: GuideStep, heading: string, body: string): string {
  const t = stringsFor(state);
  return (
    `<h1 id="guide-title">${esc(t.guide.title)}</h1>` +
    `<p class="guide-what">${esc(t.guide.what)}</p>` +
    `<p class="guide-step" data-guide-step="${step}">${esc(fmt(t.guide.stepOf, { a: step, b: STEPS }))}</p>` +
    `<h2 id="${GUIDE_HEADING}" tabindex="-1">${esc(heading)}</h2>` +
    body
  );
}

function rowMarkup(row: Row, state: AppState, t: Strings): string {
  const guide = state.guide;
  const progress = guide.progress[row.id];
  const checked = guide.selected.includes(row.id);
  // Once tried, a row is settled or has its own retry: its box has nothing left to do.
  const free = row.action !== undefined && !guide.running && progress === undefined;
  const text = t.guide.connectors[row.id];
  const status = statusText(row, progress, t);
  const settled = progress?.phase === "done" || progress?.phase === "restart";
  const retry =
    progress?.phase === "failed" && !guide.running
      ? `<button type="button" class="quiet narrow" data-guide-retry="${row.id}" data-focus="retry-${row.id}">${esc(t.guide.retry)}</button>`
      : "";
  return (
    `<li class="guide-item" data-guide-row="${row.id}">` +
    `<input type="checkbox" id="guide-pick-${row.id}" data-guide-pick="${row.id}" aria-describedby="guide-desc-${row.id}"` +
    `${checked || settled || row.note === "rowInstalled" ? " checked" : ""}${free ? "" : " disabled"}>` +
    `<label for="guide-pick-${row.id}" class="guide-label">${mark(row.id, row.name, row.brand, state.icons)}` +
    `<span class="guide-name">${esc(row.name)}</span></label>` +
    `<div class="guide-body" id="guide-desc-${row.id}"><p class="guide-desc">${esc(text.what)}</p>` +
    `<p class="guide-ex">${esc(fmt(t.guide.example, { a: text.example }))}</p>` +
    (status.text === "" ? "" : `<p class="guide-status ${status.tone}" data-guide-status="${row.id}">${esc(status.text)}</p>`) +
    `${retry}</div></li>`
  );
}

/** Step 1, "What do you want to connect?": the suggestions, unchecked, and the two ways on. */
export function step1Markup(state: AppState): string {
  const t = stringsFor(state);
  const guide = state.guide;
  const rows = suggestionRows(state);
  const offline = catalogOffline(state) ? `<p class="note" data-guide-offline>${esc(t.guide.offline)}</p>` : "";
  const ticked = actionableSelection(state, guide.selected);
  const attempted = Object.keys(guide.progress).length > 0;
  const anyFailed = Object.values(guide.progress).some((progress) => progress.phase === "failed");

  // Installing is the main action while a tick is waiting for it, also after an
  // earlier run: otherwise "Continue" would silently drop that tick. With
  // nothing left to install, the way on is "Continue".
  const actions = attempted && pendingSelection(state).length === 0
    ? `<button type="button" class="${anyFailed ? "quiet" : "primary"} guide-go" data-guide-continue${guide.running ? " disabled" : ""}>${esc(t.guide.continueOn)}</button>`
    : `<button type="button" class="primary guide-go" data-guide-install${ticked.length === 0 || guide.running ? " disabled" : ""}>${esc(guide.running ? t.guide.installing : t.guide.install)}</button>` +
      `<button type="button" class="quiet guide-go" data-guide-continue${guide.running ? " disabled" : ""}>${esc(attempted ? t.guide.continueOn : t.guide.continueWithout)}</button>`;

  const body =
    `<p class="guide-sub">${esc(t.guide.step1Sub)}</p>${offline}` +
    `<ul class="guide-list">${rows.map((row) => rowMarkup(row, state, t)).join("")}</ul>` +
    (attempted || ticked.length > 0 || rows.every((row) => row.action === undefined) ? "" : `<p class="hint guide-hint">${esc(t.guide.installHint)}</p>`) +
    `<div class="guide-actions">${actions}</div>` +
    `<p class="guide-more"><button type="button" class="textlink" data-guide-catalog>${esc(t.guide.catalogLink)}</button> ` +
    `<span class="hint">${esc(t.guide.catalogNote)}</span></p>`;
  return guideFrame(state, 1, t.guide.step1Title, body);
}
