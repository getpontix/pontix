import { SignInError } from "./api.js";
import { format as fmt, type Strings } from "./i18n.js";

/**
 * The browser-side sign-in flow, with nothing of the page in it.
 *
 * A connector can be signed in three ways, and each has its own entry point:
 *
 * - `redirect`: the provider's own sign-in page, opened in a tab. The panel
 *   cannot see it finish, so it reloads once when the operator comes back.
 * - `cli`: the connector's CLI login, run on the panel host. One request that
 *   blocks until the person is done in the browser.
 * - `interactive`: a login that asks questions, run in the background and
 *   carried step by step (`connect.ts`).
 *
 * They share the same pieces (the starting state, the link to the sign-in
 * browser, closing it, a login already running, success and failure), and keep
 * their small differences on purpose; `signin.test.ts` pins each one. Everything
 * that touches the page (notes, buttons, the viewer, the clock, focus) comes in
 * through `SignInDeps` and `Ui`, so this file runs in node.
 */

/** A text slot in a row, written to by the flow. */
export interface NoteView {
  text(): string;
  setText(text: string): void;
  setTone(tone: Tone): void;
  appendText(text: string): void;
  /** A link to a page the flow opened for the operator, in a new tab. */
  appendLink(href: string, label: string): void;
  /** A link to the sign-in browser, which opens through the viewer's own window. */
  appendViewLink(href: string, label: string): void;
}

export type Tone = "plain" | "ok" | "bad";

/** The button that started the flow. */
export interface ButtonView {
  setDisabled(disabled: boolean): void;
  setLabel(label: string): void;
}

/**
 * The row's parts. `note` and `button` are the ones found when the button was
 * pressed; the `fresh` lookups find them again, for the places that write after
 * the row may have been redrawn.
 */
export interface Ui {
  readonly note: NoteView;
  readonly button: ButtonView;
  freshNote(): NoteView | null;
  freshButton(): ButtonView | null;
}

/** The sign-in browser's window. */
export interface Viewer {
  /** The address it is served at, or null when sign-ins run on this machine. */
  url(): string | null;
  open(url: string): void;
  close(): void;
  isOpen(): boolean;
}

export interface SignInDeps {
  readonly viewer: Viewer;
  /** Opens a tab; false when the browser blocked it. */
  openTab(url: string): boolean;
  /** Redraws what the panel knows, keeping the row of `id` open. */
  reload(id: string): Promise<void>;
  /** Calls `listener` when the page is looked at again; returns what takes it back. */
  onFocus(listener: () => void): () => void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** What the flow needs to know about the connector. */
export interface SignInTarget {
  readonly id: string;
  readonly displayName: string;
  readonly t: Strings;
  readonly ui: Ui;
}

export interface RedirectRequest extends SignInTarget {
  readonly start: () => Promise<{ readonly url: string }>;
  /** The environment variables the connector's credential fields are named after. */
  readonly credentials: readonly { readonly name: string; readonly env: string }[];
}

export interface CliRequest extends SignInTarget {
  /** Resolves when the login ended; `message` is what to show when it did not work. */
  readonly run: () => Promise<{ readonly ok: boolean; readonly message?: string }>;
}

export interface InteractiveRequest extends SignInTarget {
  /** Whether this connector's login is carried out in the sign-in browser. */
  readonly browserLogin: boolean;
  /** Whether the page already carries a login for this account. */
  readonly isRunning: () => boolean;
  readonly start: () => Promise<{ readonly session: string }>;
  /** Starts carrying the session; `onDone` is called once, when it is over. */
  readonly carry: (session: string, onDone: (ok: boolean, message: string, cancelled: boolean) => void) => void;
}

export interface SignIn {
  redirect(request: RedirectRequest): Promise<void>;
  cli(request: CliRequest): Promise<void>;
  interactive(request: InteractiveRequest): Promise<void>;
}

/** How often to check that the sign-in browser's window is still there. */
export const WATCH_MS = 1000;

const isHttp = (url: string | null): url is string => url !== null && /^https?:\/\//i.test(url);

export function createSignIn(deps: SignInDeps): SignIn {
  const { viewer } = deps;

  /**
   * The sign-in that is waiting for its owner to come back, if there is one.
   *
   * Held so that starting a second sign-in can take the first one's listener
   * away: each press would otherwise leave another behind, and one return to
   * the page would reload it once per press.
   */
  let stopWaiting: (() => void) | undefined;

  /** Reloads once, the next time this page is looked at again. */
  function reloadOnReturn(id: string): void {
    stopWaiting?.();
    const stop = deps.onFocus(() => {
      stop();
      stopWaiting = undefined;
      void deps.reload(id);
    });
    stopWaiting = stop;
  }

  /** A link to the sign-in browser, when its address is a web one. */
  function appendViewLink(into: NoteView, t: Strings): void {
    const url = viewer.url();
    if (!isHttp(url)) return;
    if (into.text() !== "") into.appendText(" ");
    into.appendViewLink(url, t.loginViewOpen);
  }

  /**
   * Offers the link to the sign-in browser when there is no window: blocked
   * now, or closed before the sign-in ended, which would otherwise leave the
   * operator waiting it out. A link next to a window that is already open is
   * one step too many. Offered once.
   *
   * `write` draws the link and may find nothing to draw into.
   */
  function watchViewLink(note: NoteView, t: Strings, write: () => void, watch: boolean): () => void {
    let linked = false;
    const offerLink = (): void => {
      if (linked || viewer.isOpen()) return;
      linked = true;
      write();
    };
    if (viewer.isOpen()) note.setText(t.loginWindowOpen);
    offerLink();
    const handle = watch ? deps.setInterval(offerLink, WATCH_MS) : undefined;
    return () => deps.clearInterval(handle);
  }

  function starting(ui: Ui, text: string): void {
    ui.note.setTone("plain");
    ui.note.setText(text);
  }

  return {
    async redirect({ id, displayName, t, ui, start, credentials }) {
      ui.button.setDisabled(true);
      ui.button.setLabel(t.signInStarting);
      starting(ui, "");

      try {
        const { url } = await start();
        if (deps.openTab(url)) {
          // Armed only once a tab actually opened, and nothing is missed by
          // waiting: `openTab` is synchronous, so no event can reach this page
          // between it returning and this line. Arming it unconditionally cost
          // the blocked case its only way out: coming back to this page for any
          // reason would redraw the row and take the fallback link below with
          // it, with the listener already spent.
          reloadOnReturn(id);
          ui.note.setText(fmt(t.signInOpened, { a: displayName }));
        } else {
          // The request came after an await, which is exactly when a popup
          // blocker acts. Doing nothing would look like a button that does not
          // work.
          ui.note.setText(`${t.signInBlocked} `);
          ui.note.appendLink(url, fmt(t.signInOpenLink, { a: displayName }));
        }
      } catch (error) {
        ui.note.setTone("bad");
        if (error instanceof SignInError && error.error === "client_id_missing") {
          // The table names variables, not fields, so that is the name the
          // operator can find on the page.
          const env = credentials.find((field) => field.name === error.field)?.env;
          ui.note.setText(fmt(t.signInClientMissing, { a: env ?? error.field ?? "" }));
        } else {
          ui.note.setText(t.signInFailed);
        }
      } finally {
        ui.button.setDisabled(false);
        ui.button.setLabel(fmt(t.signInWith, { a: displayName }));
      }
    },

    async cli({ id, displayName, t, ui, run }) {
      const { note, button } = ui;
      button.setDisabled(true);
      button.setLabel(t.signInStarting);
      starting(ui, t.loginRunning);
      // Opened here, before the first await, while the click still counts as
      // the operator's gesture: later, a popup blocker would stop it.
      const address = viewer.url();
      if (isHttp(address)) viewer.open(address);
      const stopWatching = watchViewLink(note, t, () => appendViewLink(note, t), address !== null);

      let stored = false;
      try {
        const result = await run();
        if (result.ok) {
          stored = true;
        } else {
          note.setTone("bad");
          note.setText(result.message ?? t.loginFailed);
        }
      } catch (error) {
        note.setTone("bad");
        // login_in_progress (409): an earlier sign-in for this account is still
        // waiting, often from before a page reload. It is not a failure, and
        // its browser view is exactly where the operator should go, so keep the
        // link and the view.
        if (error instanceof SignInError && error.error === "login_in_progress") {
          note.setText(t.loginBusy);
          appendViewLink(note, t);
          return;
        }
        note.setText(t.loginFailed);
      } finally {
        stopWatching();
        button.setDisabled(false);
        button.setLabel(fmt(t.signInWith, { a: displayName }));
      }
      // The sign-in browser is done, so its view has nothing left to show.
      viewer.close();

      if (!stored) return;
      await deps.reload(id);
      const fresh = ui.freshNote();
      if (fresh !== null) {
        fresh.setTone("ok");
        fresh.setText(t.loginDone);
      }
    },

    async interactive({ id, t, ui, browserLogin, isRunning, start, carry }) {
      const { note, button } = ui;
      // A redraw gives this account a fresh button; a second press must not start another.
      if (isRunning()) return;
      button.setDisabled(true);
      starting(ui, t.connectStarting);
      // A sign-in that runs in the browser opens it with this click, before the
      // first await, while a popup blocker still counts it as the operator's own.
      const address = viewer.url();
      const inBrowser = browserLogin && isHttp(address);
      if (inBrowser) viewer.open(address);
      let session: string;
      try {
        session = (await start()).session;
      } catch (error) {
        if (error instanceof SignInError && error.error === "login_in_progress" && error.session !== undefined) {
          // This panel session started it and the page lost track (a reload, a
          // dropped connection): pick it up rather than make the operator wait
          // out its timeout. Another session's login names no id, and says busy
          // below.
          session = error.session;
        } else {
          note.setTone("bad");
          note.setText(
            error instanceof SignInError && error.error === "login_in_progress"
              ? t.connectBusy
              : error instanceof SignInError && error.error === "server_url_missing"
                ? t.connectNeedsServerUrl
                : t.connectFailed,
          );
          // Nothing started, so the window opened for it has nothing to show.
          if (inBrowser) viewer.close();
          button.setDisabled(false);
          return;
        }
      }
      note.setText("");
      // The link only when there is no window to look at: blocked, or closed
      // before the sign-in ended. A QR or code login never needs the browser.
      const stopWatching = inBrowser
        ? watchViewLink(
            note,
            t,
            () => {
              const current = ui.freshNote();
              if (current === null) return;
              current.setText(`${t.loginViewHint} `);
              appendViewLink(current, t);
            },
            true,
          )
        : () => undefined;
      carry(session, (ok, message, cancelled) => {
        stopWatching();
        viewer.close();
        // Looked up now, not captured: the row has most likely been redrawn since.
        const noteNow = ui.freshNote();
        ui.freshButton()?.setDisabled(false);
        // Cancelled: the step view is closed and the row is as it was.
        if (cancelled) return;
        if (!ok) {
          if (noteNow !== null) {
            noteNow.setTone("bad");
            noteNow.setText(message === "" ? t.connectFailed : message);
          }
          return;
        }
        void deps.reload(id).then(() => {
          const fresh = ui.freshNote();
          if (fresh === null) return;
          fresh.setTone("ok");
          fresh.setText(t.connectDone);
        });
      });
    },
  };
}
