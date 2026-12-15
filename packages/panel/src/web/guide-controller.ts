import type { InstallResult, ModulesAnswer } from "./api.js";
import type { ConnectAnswer, GuideAnswer, PanelModule, Section } from "./contract.js";
import { announceFor, emptyGuide, nextConnection, pendingSelection, suggestionRows, guideTools, step1Markup, GUIDE_HEADING, type Progress } from "./guide.js";
import { connectionMarkup, connectionText, exampleMarkup, step2Markup, WAIT_ID, EXAMPLE_ID } from "./guide-connect.js";
import { format as fmt, type Strings } from "./i18n.js";
import type { AppState } from "./state.js";

/**
 * What a press does in the first-run guide.
 *
 * The page hands in everything that touches the world (the panel's calls, the
 * document, timers), so the whole flow runs in node against fakes. It holds no
 * state of its own: the guide's state is `state.guide`, and the connection
 * details are `state.connect`, shared with the Connect view on purpose.
 */

/** How often the page asks whether an AI client connected, while step 2 is on screen. */
export const POLL_MS = 2000;

/**
 * Where focus goes after a repaint: the step's heading, wherever it already was
 * (the heading when that control is gone or disabled), or, after an install
 * run, the first thing left to do.
 */
export type GuideFocus = "heading" | "keep" | "next";

export interface GuideDeps {
  readonly state: AppState;
  t(): Strings;
  readonly api: {
    install(id: string, token: string | null): Promise<InstallResult>;
    enable(id: string, token: string | null): Promise<ModulesAnswer>;
    loadModules(): Promise<readonly PanelModule[] | null>;
    loadConnect(): Promise<ConnectAnswer | null>;
    loadGuide(): Promise<GuideAnswer | null>;
    finish(token: string | null): Promise<boolean>;
  };
  /** Draws the guide. */
  paint(markup: { readonly tools: string; readonly body: string }, focus: GuideFocus): void;
  /** Replaces the contents of one element, leaving everything else (and so focus and scroll) alone. */
  patch(id: string, markup: string): void;
  /** Says something politely to a screen reader. */
  announce(text: string): void;
  /** Runs `tick` every `ms` until the returned function is called. */
  every(ms: number, tick: () => void): () => void;
  /** Whether the tab is visible: nothing is polled in the background. */
  visible(): boolean;
  /** Hides the guide and shows the panel on `section`. */
  leave(section: Section): void;
  /** Drops what the Connect view holds (the token) when the guide stops showing it. */
  forgetConnect(): void;
  toast(message: string): void;
  /** Redraws the panel after a connector settled while the guide was no longer on screen. */
  refresh(): void;
}

export function createGuideController(deps: GuideDeps) {
  const { state } = deps;
  let stopPolling: (() => void) | undefined;
  /** Goes up on reset (sign-out), so an install run started before it stops touching the page. */
  let session = 0;

  function render(focus: GuideFocus): void {
    deps.paint({ tools: guideTools(state), body: state.guide.step === 1 ? step1Markup(state) : step2Markup(state) }, focus);
  }

  /** The same view again, after something it shows changed. Never moves focus. */
  function repaint(): void {
    if (state.guide.active) render("keep");
  }

  function setProgress(id: string, progress: Progress | undefined): void {
    const { [id]: _dropped, ...rest } = state.guide.progress;
    state.guide = { ...state.guide, progress: progress === undefined ? rest : { ...rest, [id]: progress } };
  }

  function nameOf(id: string): string {
    return suggestionRows(state).find((row) => row.id === id)?.name ?? id;
  }

  function note(id: string, progress: Progress): void {
    setProgress(id, progress);
    const said = announceFor(deps.t(), nameOf(id), progress);
    if (state.guide.active) {
      render("keep");
      if (said !== "") deps.announce(said);
      return;
    }
    // Skipped while it was installing: the run goes on, because the person asked
    // for it, so the panel they are looking at shows how it ended.
    if (progress.phase === "done" || progress.phase === "restart" || progress.phase === "failed") {
      deps.refresh();
      deps.toast(said);
    }
  }

  // -- step 1 ---------------------------------------------------------------

  /** One connector, from the half that has not worked yet. */
  async function one(id: string, from: "install" | "enable"): Promise<void> {
    const started = session;
    if (from === "install") {
      note(id, { phase: "installing" });
      let result: InstallResult;
      try {
        result = await deps.api.install(id, state.token);
      } catch {
        result = { ok: false, error: "network" };
      }
      if (started !== session) return;
      // Already there (an earlier attempt got that far): carry on to turning it on.
      if (!result.ok && result.error !== "already_installed") {
        note(id, { phase: "failed", stage: "install", error: result.error });
        return;
      }
      if (result.ok) {
        if (result.modules !== undefined) state.modules = result.modules;
        state.catalog = state.catalog.map((entry) => (entry.id === id ? { ...entry, installed: true } : entry));
        // On disk but not loaded: only a restart loads it, so it cannot be turned on yet.
        if (!result.live) {
          note(id, { phase: "restart" });
          return;
        }
      }
    }
    note(id, { phase: "enabling" });
    try {
      const { modules } = await deps.api.enable(id, state.token);
      if (started !== session) return;
      state.modules = modules;
    } catch {
      if (started !== session) return;
      note(id, { phase: "failed", stage: "enable", error: "enable" });
      return;
    }
    note(id, { phase: "done" });
  }

  async function run(plan: readonly { readonly id: string; readonly from: "install" | "enable" }[]): Promise<void> {
    if (state.guide.running || plan.length === 0) return;
    state.guide = { ...state.guide, running: true };
    for (const { id } of plan) setProgress(id, { phase: "waiting" });
    render("keep");
    // One at a time: two package-manager runs in one directory would trip over each other.
    // A failure is that connector's own; the next one still runs.
    const started = session;
    for (const { id, from } of plan) {
      await one(id, from);
      if (started !== session) return;
    }
    state.guide = { ...state.guide, running: false };
    if (!state.guide.active) return;
    const progress = Object.values(state.guide.progress);
    const done = progress.filter((entry) => entry.phase === "done" || entry.phase === "restart").length;
    render("next");
    deps.announce(fmt(deps.t().guide.announceSummary, { a: done, b: progress.length }));
  }

  return {
    /** Shows the guide, on step 1 with nothing ticked. */
    open(): void {
      stopPolling?.();
      state.guide = { ...emptyGuide(), active: true };
      render("heading");
    },

    /** Re-draws after a change of language, or any change made outside this controller. */
    repaint,

    toggle(id: string, checked: boolean): void {
      if (state.guide.running) return;
      const others = state.guide.selected.filter((other) => other !== id);
      state.guide = { ...state.guide, selected: checked ? [...others, id] : others };
      render("keep");
    },

    async install(): Promise<void> {
      const chosen = pendingSelection(state);
      const rows = suggestionRows(state);
      await run(
        chosen.map((id) => ({ id, from: rows.find((row) => row.id === id)?.action === "enable" ? ("enable" as const) : ("install" as const) })),
      );
    },

    /** Another go at one connector, only at the half that failed. */
    async retry(id: string): Promise<void> {
      const failed = state.guide.progress[id];
      if (failed?.phase !== "failed") return;
      await run([{ id, from: failed.stage === "enable" ? "enable" : "install" }]);
    },

    // -- step 2 -------------------------------------------------------------

    /** Opens step 2: the connection details are asked for now, never earlier. */
    async toStep2(): Promise<void> {
      if (state.guide.running) return;
      // What is known about the connection is kept across Back: a client that
      // stays connected does not shake hands again, so it would be lost.
      state.guide = { ...state.guide, step: 2 };
      state.connect = null;
      state.revealed = false;
      render("heading");
      if (state.guide.connection.status !== "connected") startPolling();
      const connect = await deps.api.loadConnect();
      // Left again before the answer came back: do not keep what nobody asked for.
      if (state.guide.step !== 2 || !state.guide.active) return;
      state.connect = connect;
      if (connect === null) deps.toast(deps.t().connectUnreadable);
      render("keep");
    },

    back(): void {
      stopPolling?.();
      deps.forgetConnect();
      state.guide = { ...state.guide, step: 1 };
      render("heading");
    },

    /** Skip, Finish and the catalogue link all end the guide for good. */
    async leave(section: Section): Promise<void> {
      stopPolling?.();
      deps.forgetConnect();
      state.guide = { ...state.guide, active: false };
      const saved = await deps.api.finish(state.token);
      // The panel opens either way: a guide that cannot be recorded as finished must not trap anyone.
      if (!saved) deps.toast(deps.t().guide.saveFailed);
      deps.leave(section);
    },

    /** Stops everything it started: for sign-out and for a page that closes the guide itself. */
    reset(): void {
      session += 1;
      stopPolling?.();
      state.guide = emptyGuide();
    },
  };

  // -- the signal -----------------------------------------------------------

  function startPolling(): void {
    stopPolling?.();
    let busy = false;
    const tick = async (): Promise<void> => {
      // Only while the step is on screen and the tab is visible, and never two at once.
      if (busy || !state.guide.active || state.guide.step !== 2 || !deps.visible()) return;
      busy = true;
      try {
        const answer = await deps.api.loadGuide();
        if (answer === null || !answer.pending || !state.guide.active || state.guide.step !== 2) return;
        const before = state.guide.connection;
        const shown = connectionMarkup(state);
        const after = nextConnection(before, answer.connection);
        state.guide = { ...state.guide, connection: after };
        // Taking the baseline changes the state but not what is on screen.
        if (connectionMarkup(state) !== shown) {
          deps.patch(WAIT_ID, connectionMarkup(state));
          deps.patch(EXAMPLE_ID, exampleMarkup(state));
          deps.announce(connectionText(state));
        }
        // Once connected there is nothing more to learn. "Unsupported" is not
        // final: a server that is still starting has no status file yet and
        // reads the same as an older one.
        if (after.status === "connected") stopPolling?.();
      } finally {
        busy = false;
      }
    };
    stopPolling = deps.every(POLL_MS, () => void tick());
    void tick();
  }
}

export type GuideController = ReturnType<typeof createGuideController>;
export { GUIDE_HEADING };
