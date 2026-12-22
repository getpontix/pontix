import { SignInError } from "./api.js";
import { format as fmt, type Strings } from "./i18n.js";
import type { Ui, Viewer } from "./signin.js";

/**
 * The browser-side flow for a connector that reads the owner's own session from
 * the Pontix browser, when "Test connection" finds none.
 *
 * The panel host opens the site's page in that browser; this opens the viewer so
 * the owner can sign in by hand (CAPTCHA included), keeps a link to it, and runs
 * the test again every few seconds until the session exists. Pontix never types,
 * clicks or solves anything there. Nothing of the page is in this file: it comes
 * in through `SessionSignInDeps` and `Ui`, so it runs in node.
 */

export interface SessionSignInDeps {
  readonly viewer: Viewer;
  sleep(ms: number): Promise<void>;
}

/** What the flow reads of a test answer; the page's own type carries more. */
export interface TestAnswer {
  readonly ok: boolean;
  readonly code?: string;
}

export interface SessionSignInRequest<R extends TestAnswer> {
  /** Names the test being waited on (connector and account): a second wait for the same one is refused. */
  readonly key: string;
  readonly displayName: string;
  readonly t: Strings;
  readonly ui: Ui;
  /** Asks the panel host to open the site's page in the Pontix browser. */
  readonly open: () => Promise<void>;
  /** Runs the connection test again. */
  readonly retest: () => Promise<R>;
  /** Shows an answer that is not "still no session" the way any test answer is shown. */
  readonly show: (answer: R) => void;
}

/** How often the test runs again while the owner signs in. */
export const SESSION_SIGN_IN_POLL_MS = 3000;
/**
 * How long the owner has to sign in. Written out as "5 minutes" in
 * `sessionSignInTimeout` (i18n.ts, en and es): change them together.
 */
export const SESSION_SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** Failed tests in a row (a dropped connection) before the page stops waiting. */
const MAX_FAILURES = 3;

const isHttp = (url: string | null): url is string => url !== null && /^https?:\/\//i.test(url);

/**
 * Whether a test answer means "open the Pontix browser": no session, on a
 * connector that reads the owner's own. `auth_required` from a connector with
 * typed credentials keeps its meaning and never comes here.
 */
export function needsBrowserSession(answer: TestAnswer, module: { readonly browserSignIn?: string } | undefined): boolean {
  return !answer.ok && answer.code === "auth_required" && module?.browserSignIn !== undefined;
}

export function createSessionSignIn(deps: SessionSignInDeps): { run<R extends TestAnswer>(request: SessionSignInRequest<R>): Promise<void> } {
  const { viewer } = deps;
  const waiting = new Set<string>();

  return {
    async run<R extends TestAnswer>({ key, displayName, t, ui, open, retest, show }: SessionSignInRequest<R>) {
      if (waiting.has(key)) return;
      waiting.add(key);
      const say = (text: string, tone: "plain" | "bad"): void => {
        const note = ui.freshNote();
        note?.setTone(tone);
        note?.setText(text);
      };
      try {
        const address = viewer.url();
        if (!isHttp(address)) {
          say(fmt(t.sessionSignInUnsupported, { a: displayName }), "bad");
          return;
        }
        try {
          await open();
        } catch (error) {
          say(
            error instanceof SignInError && error.error === "not_supported"
              ? fmt(t.sessionSignInUnsupported, { a: displayName })
              : t.sessionSignInFailed,
            "bad",
          );
          return;
        }

        // The viewer may be blocked here (a popup blocker counts only a click),
        // so the link is always drawn: it is the way in when the window is not.
        say(`${fmt(t.sessionSignInWaiting, { a: displayName })} `, "plain");
        ui.freshNote()?.appendViewLink(address, t.loginViewOpen);
        viewer.open(address);
        let shown = viewer.isOpen();

        let failures = 0;
        for (let waited = 0; waited < SESSION_SIGN_IN_TIMEOUT_MS; waited += SESSION_SIGN_IN_POLL_MS) {
          await deps.sleep(SESSION_SIGN_IN_POLL_MS);
          if (viewer.isOpen()) shown = true;
          // Read before the test: the owner may sign in and close the window at once.
          const closed = shown && !viewer.isOpen();
          let answer: R;
          try {
            answer = await retest();
            failures = 0;
          } catch {
            failures += 1;
            if (failures < MAX_FAILURES) continue;
            say(t.checkFailed, "bad");
            viewer.close();
            return;
          }
          if (answer.ok || answer.code !== "auth_required") {
            viewer.close();
            show(answer);
            return;
          }
          if (closed) {
            say(t.sessionSignInClosed, "plain");
            return;
          }
        }
        viewer.close();
        say(t.sessionSignInTimeout, "plain");
      } finally {
        waiting.delete(key);
      }
    },
  };
}
