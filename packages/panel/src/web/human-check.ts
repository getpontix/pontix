import { SignInError, type HumanCheckPoll } from "./api.js";
import { format as fmt, type Strings } from "./i18n.js";
import type { Ui, Viewer } from "./signin.js";

/**
 * The browser-side flow of a human check, with nothing of the page in it.
 *
 * The owner passes the check in the Pontix browser; the panel host watches for
 * the proof. This opens the viewer window with the click (while a popup
 * blocker still counts it as the owner's own), polls the check until it ends,
 * closes the viewer, and redraws the module list so the notice goes away. It
 * never clicks or types anything in the browser: the box is the owner's.
 */

export interface HumanCheckDeps {
  readonly viewer: Viewer;
  /** Redraws what the panel knows, keeping the row of `id` open. */
  reload(id: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface HumanCheckRequest {
  readonly id: string;
  readonly displayName: string;
  readonly t: Strings;
  readonly ui: Ui;
  readonly start: () => Promise<{ readonly session: string }>;
  readonly poll: (session: string) => Promise<HumanCheckPoll | null>;
}

/** How often the page asks how the check is going. */
export const HUMAN_CHECK_POLL_MS = 1000;
/** Failed polls in a row (a dropped connection) before the page gives up on the check. */
const MAX_POLL_FAILURES = 5;

const isHttp = (url: string | null): url is string => url !== null && /^https?:\/\//i.test(url);

export function createHumanCheck(deps: HumanCheckDeps): { run(request: HumanCheckRequest): Promise<void> } {
  const { viewer } = deps;
  /** Connectors whose check this page is carrying: a second press must not start another. */
  const running = new Set<string>();

  return {
    async run({ id, displayName, t, ui, start, poll }) {
      if (running.has(id)) return;
      running.add(id);
      const { note, button } = ui;
      button.setDisabled(true);
      note.setTone("plain");
      note.setText(t.humanCheckWaiting);
      // Before the first await, while the click still counts as the owner's gesture.
      const address = viewer.url();
      const inBrowser = isHttp(address);
      if (inBrowser) viewer.open(address);

      const fail = (text: string): void => {
        const noteNow = ui.freshNote();
        noteNow?.setTone("bad");
        noteNow?.setText(text);
      };

      try {
        let session: string;
        try {
          session = (await start()).session;
        } catch (error) {
          // Nothing started, so the window opened for it has nothing to show.
          if (inBrowser) viewer.close();
          const code = error instanceof SignInError ? error.error : "";
          fail(code === "check_in_progress" ? t.humanCheckBusy : code === "not_supported" ? t.humanCheckUnsupported : t.humanCheckFailed);
          return;
        }

        let failures = 0;
        let last: HumanCheckPoll | null = null;
        for (;;) {
          await deps.sleep(HUMAN_CHECK_POLL_MS);
          try {
            last = await poll(session);
            failures = 0;
          } catch {
            failures += 1;
            if (failures < MAX_POLL_FAILURES) continue;
            last = null;
          }
          if (last === null || last.state !== "running") break;
        }

        // Over either way: the window has nothing left to show. Only one this
        // flow opened is closed.
        if (inBrowser) viewer.close();
        if (last === null) {
          fail(t.humanCheckLost);
        } else if (last.state === "done") {
          await deps.reload(id);
          const fresh = ui.freshNote();
          fresh?.setTone("ok");
          fresh?.setText(fmt(t.humanCheckDone, { a: displayName }));
        } else if (last.state === "timeout") {
          fail(t.humanCheckTimeout);
        } else if (last.state === "cancelled") {
          const noteNow = ui.freshNote();
          noteNow?.setTone("plain");
          noteNow?.setText(t.humanCheckCancelled);
        } else {
          fail(last.message === undefined || last.message === "" ? t.humanCheckFailed : `${t.humanCheckFailed} (${last.message})`);
        }
      } finally {
        running.delete(id);
        ui.freshButton()?.setDisabled(false);
      }
    },
  };
}
