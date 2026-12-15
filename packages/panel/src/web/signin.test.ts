import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInError } from "./api.js";
import { format as fmt, STRINGS } from "./i18n.js";
import {
  WATCH_MS,
  createSignIn,
  type ButtonView,
  type InteractiveRequest,
  type NoteView,
  type Tone,
  type Ui,
} from "./signin.js";

/**
 * The sign-in flow with a fake page: notes that remember what they were told,
 * a viewer window that can be blocked or closed by hand, and a fake clock.
 * Each kind keeps its own small differences on purpose, and each is pinned
 * here, so a change that merges two of them has to say so by editing a test.
 */

const t = STRINGS.en;
const VIEW = "http://localhost:6080/vnc.html";

/** A note: its text with links drawn inline, and the tone it was given last. */
class FakeNote implements NoteView {
  shown = "";
  tone: Tone = "plain";
  setText(text: string): void {
    this.shown = text;
  }
  text(): string {
    return this.shown;
  }
  setTone(tone: Tone): void {
    this.tone = tone;
  }
  appendText(text: string): void {
    this.shown += text;
  }
  appendLink(href: string, label: string): void {
    this.shown += `[${label}](${href})`;
  }
  appendViewLink(href: string, label: string): void {
    this.shown += `[view:${label}](${href})`;
  }
}

class FakeButton implements ButtonView {
  disabled = false;
  label = "";
  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
  }
  setLabel(label: string): void {
    this.label = label;
  }
}

/** A row that can be "redrawn": the fresh lookups then find new parts, the captured ones are stale. */
class FakeRow implements Ui {
  note = new FakeNote();
  button = new FakeButton();
  current = { note: this.note as FakeNote | null, button: this.button as FakeButton | null };
  redraw(): { note: FakeNote; button: FakeButton } {
    const fresh = { note: new FakeNote(), button: new FakeButton() };
    this.current = fresh;
    return fresh;
  }
  freshNote(): NoteView | null {
    return this.current.note;
  }
  freshButton(): ButtonView | null {
    return this.current.button;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, bad) => {
    resolve = ok;
    reject = bad;
  });
  return { promise, resolve, reject };
}

function setup(options: { url?: string | null; blockViewer?: boolean; blockTab?: boolean } = {}) {
  const log: string[] = [];
  const state = { url: options.url === undefined ? VIEW : options.url, open: false };
  const focus = new Set<() => void>();
  const reloads = deferred<void>();
  reloads.resolve();
  const deps = {
    viewer: {
      url: () => state.url,
      open: (url: string) => {
        log.push(`open ${url}`);
        state.open = options.blockViewer !== true;
      },
      close: () => {
        log.push("close");
        state.open = false;
      },
      isOpen: () => state.open,
    },
    openTab: vi.fn((url: string) => {
      log.push(`tab ${url}`);
      return options.blockTab !== true;
    }),
    reload: vi.fn((id: string) => {
      log.push(`reload ${id}`);
      return reloads.promise;
    }),
    onFocus: vi.fn((listener: () => void) => {
      focus.add(listener);
      return () => focus.delete(listener);
    }),
    setInterval: (callback: () => void, ms: number) => setInterval(callback, ms),
    clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
  };
  return { signIn: createSignIn(deps), deps, log, view: state, focus, row: new FakeRow() };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const flush = () => vi.advanceTimersByTimeAsync(0);
const GOOGLE = { id: "gcal", displayName: "Google Calendar", credentials: [{ name: "clientId", env: "GCAL_CLIENT_ID" }] };

describe("redirect (the provider's page, then a reload on return)", () => {
  function run(s: ReturnType<typeof setup>, start: () => Promise<{ url: string }>) {
    return s.signIn.redirect({ ...GOOGLE, t, ui: s.row, start });
  }

  it("shows the starting label on the button and an empty plain note while it asks", async () => {
    const s = setup();
    const pending = deferred<{ url: string }>();
    s.row.note.shown = "old";
    s.row.note.tone = "bad";
    const done = run(s, () => pending.promise);
    expect(s.row.button.disabled).toBe(true);
    expect(s.row.button.label).toBe(t.signInStarting);
    expect(s.row.note.shown).toBe("");
    expect(s.row.note.tone).toBe("plain");
    pending.resolve({ url: "https://accounts.example/auth" });
    await done;
  });

  it("opens the tab, says so, and re-enables the button with the provider's name", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/auth" }));
    expect(s.deps.openTab).toHaveBeenCalledWith("https://accounts.example/auth");
    expect(s.row.note.shown).toBe(fmt(t.signInOpened, { a: "Google Calendar" }));
    expect(s.row.note.tone).toBe("plain");
    expect(s.row.button.disabled).toBe(false);
    expect(s.row.button.label).toBe(fmt(t.signInWith, { a: "Google Calendar" }));
  });

  it("never touches the sign-in browser's viewer", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/auth" }));
    expect(s.log).toEqual(["tab https://accounts.example/auth"]);
  });

  it("reloads once, when the page is looked at again, keeping this connector's row open", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/auth" }));
    expect(s.focus.size).toBe(1);
    expect(s.deps.reload).not.toHaveBeenCalled();
    [...s.focus][0]?.();
    expect(s.deps.reload).toHaveBeenCalledWith("gcal");
    expect(s.focus.size).toBe(0);
  });

  it("takes the first sign-in's listener away when a second one starts, so one return reloads once", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/1" }));
    await run(s, () => Promise.resolve({ url: "https://accounts.example/2" }));
    expect(s.focus.size).toBe(1);
    [...s.focus][0]?.();
    expect(s.deps.reload).toHaveBeenCalledTimes(1);
  });

  it("offers a link instead when the browser blocked the tab, and waits for no return", async () => {
    const s = setup({ blockTab: true });
    await run(s, () => Promise.resolve({ url: "https://accounts.example/auth" }));
    expect(s.row.note.shown).toBe(
      `${t.signInBlocked} [${fmt(t.signInOpenLink, { a: "Google Calendar" })}](https://accounts.example/auth)`,
    );
    expect(s.focus.size).toBe(0);
    expect(s.row.button.disabled).toBe(false);
  });

  it("a blocked press leaves the earlier press's listener alone: only an opened tab replaces it", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/1" }));
    s.deps.openTab.mockReturnValueOnce(false);
    await run(s, () => Promise.resolve({ url: "https://accounts.example/2" }));
    expect(s.focus.size).toBe(1);
  });

  it("names the environment variable when the client id is missing", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(400, "client_id_missing", "clientId")));
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(fmt(t.signInClientMissing, { a: "GCAL_CLIENT_ID" }));
    expect(s.row.button.disabled).toBe(false);
    expect(s.row.button.label).toBe(fmt(t.signInWith, { a: "Google Calendar" }));
  });

  it("falls back to the field name when no credential carries it, and to an empty name without a field", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(400, "client_id_missing", "other")));
    expect(s.row.note.shown).toBe(fmt(t.signInClientMissing, { a: "other" }));
    await run(s, () => Promise.reject(new SignInError(400, "client_id_missing")));
    expect(s.row.note.shown).toBe(fmt(t.signInClientMissing, { a: "" }));
  });

  it("says it failed on any other error, including a 409 (it has no busy text)", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(409, "login_in_progress")));
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(t.signInFailed);
    await run(s, () => Promise.reject(new Error("offline")));
    expect(s.row.note.shown).toBe(t.signInFailed);
  });

  it("writes no success text: the page reloads, it does not announce", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ url: "https://accounts.example/auth" }));
    expect(s.row.note.tone).toBe("plain");
    expect(s.row.note.shown).not.toBe(t.loginDone);
  });
});

describe("cli (a blocking login on the panel host)", () => {
  function run(s: ReturnType<typeof setup>, call: () => Promise<{ ok: boolean; message?: string }>) {
    return s.signIn.cli({ id: "gcal", displayName: "Google Calendar", t, ui: s.row, run: call });
  }

  it("shows the starting label on the button and the running text in the note", async () => {
    const s = setup({ url: null });
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    expect(s.row.button.disabled).toBe(true);
    expect(s.row.button.label).toBe(t.signInStarting);
    expect(s.row.note.shown).toBe(t.loginRunning);
    expect(s.row.note.tone).toBe("plain");
    pending.resolve({ ok: false });
    await done;
  });

  it("opens the viewer before the first await, while the click still counts", async () => {
    const s = setup();
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => {
      s.log.push("request");
      return pending.promise;
    });
    expect(s.log).toEqual(["open " + VIEW, "request"]);
    pending.resolve({ ok: true });
    await done;
  });

  it("does not open the viewer for an address that is not http(s), and still watches for it", async () => {
    const s = setup({ url: "ftp://elsewhere/view" });
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    expect(s.log).toEqual([]);
    // No window, so the link is offered now; the address is not a web one, so there is none to draw.
    expect(s.row.note.shown).toBe(t.loginRunning);
    pending.resolve({ ok: false });
    await done;
  });

  it("says a window opened, and draws no link beside it", async () => {
    const s = setup();
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    expect(s.row.note.shown).toBe(t.loginWindowOpen);
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(s.row.note.shown).toBe(t.loginWindowOpen);
    pending.resolve({ ok: true });
    await done;
  });

  it("offers the link at once when the window was blocked, appended to the running text with no hint", async () => {
    const s = setup({ blockViewer: true });
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    expect(s.row.note.shown).toBe(`${t.loginRunning} [view:${t.loginViewOpen}](${VIEW})`);
    pending.resolve({ ok: false });
    await done;
  });

  it("offers the link, once, when the window is closed before the sign-in ends", async () => {
    const s = setup();
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    s.view.open = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    const withLink = `${t.loginWindowOpen} [view:${t.loginViewOpen}](${VIEW})`;
    expect(s.row.note.shown).toBe(withLink);
    await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
    expect(s.row.note.shown).toBe(withLink);
    pending.resolve({ ok: false });
    await done;
  });

  it("writes the link into the note it started with, even after a redraw", async () => {
    const s = setup();
    const pending = deferred<{ ok: boolean; message?: string }>();
    const started = s.row.note;
    const done = run(s, () => pending.promise);
    const fresh = s.row.redraw();
    s.view.open = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(started.shown).toContain("[view:");
    expect(fresh.note.shown).toBe("");
    pending.resolve({ ok: false });
    await done;
  });

  it("stops watching when the request ends", async () => {
    const s = setup();
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    pending.resolve({ ok: false, message: "nope" });
    await done;
    s.view.open = false;
    s.row.note.shown = "x";
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(s.row.note.shown).toBe("x");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts no watch at all when there is no viewer address", async () => {
    const s = setup({ url: null });
    const pending = deferred<{ ok: boolean; message?: string }>();
    const done = run(s, () => pending.promise);
    expect(vi.getTimerCount()).toBe(0);
    pending.resolve({ ok: false });
    await done;
  });

  it("on success: re-enables the button, closes the viewer, reloads, then says it is done in the fresh note", async () => {
    const s = setup();
    const reload = deferred<void>();
    s.deps.reload.mockImplementation((id: string) => {
      s.log.push(`reload ${id}`);
      return reload.promise;
    });
    const done = run(s, () => Promise.resolve({ ok: true }));
    await flush();
    expect(s.row.button.disabled).toBe(false);
    expect(s.row.button.label).toBe(fmt(t.signInWith, { a: "Google Calendar" }));
    expect(s.log).toEqual(["open " + VIEW, "close", "reload gcal"]);
    const fresh = s.row.redraw();
    reload.resolve();
    await done;
    expect(fresh.note.tone).toBe("ok");
    expect(fresh.note.shown).toBe(t.loginDone);
  });

  it("on success with the row gone after the reload, writes nothing and does not throw", async () => {
    const s = setup();
    s.row.current = { note: null, button: null };
    await run(s, () => Promise.resolve({ ok: true }));
    expect(s.deps.reload).toHaveBeenCalledWith("gcal");
  });

  it("on a failed login: shows the CLI's message, closes the viewer, does not reload", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ ok: false, message: "wrong account" }));
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe("wrong account");
    expect(s.log).toEqual(["open " + VIEW, "close"]);
    expect(s.deps.reload).not.toHaveBeenCalled();
    expect(s.row.button.disabled).toBe(false);
  });

  it("on a failed login without a message: says it failed", async () => {
    const s = setup();
    await run(s, () => Promise.resolve({ ok: false }));
    expect(s.row.note.shown).toBe(t.loginFailed);
  });

  it("on a request that threw: says it failed, closes the viewer", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new Error("offline")));
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(t.loginFailed);
    expect(s.log).toEqual(["open " + VIEW, "close"]);
    expect(s.deps.reload).not.toHaveBeenCalled();
  });

  it("on a 409: says it is busy and links to the view, and leaves the viewer OPEN", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(409, "login_in_progress")));
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(`${t.loginBusy} [view:${t.loginViewOpen}](${VIEW})`);
    // The difference from every other end: the view is where the operator should go.
    expect(s.log).toEqual(["open " + VIEW]);
    expect(s.view.open).toBe(true);
    expect(s.deps.reload).not.toHaveBeenCalled();
  });

  it("on a 409 still re-enables the button, resets its label and stops the watch", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(409, "login_in_progress")));
    expect(s.row.button.disabled).toBe(false);
    expect(s.row.button.label).toBe(fmt(t.signInWith, { a: "Google Calendar" }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("on a 409 without a viewer address: busy text, no link", async () => {
    const s = setup({ url: null });
    await run(s, () => Promise.reject(new SignInError(409, "login_in_progress")));
    expect(s.row.note.shown).toBe(t.loginBusy);
  });

  it("has no cancel and no resume: a 409 with a session is still just busy", async () => {
    const s = setup();
    await run(s, () => Promise.reject(new SignInError(409, "login_in_progress", undefined, "sess")));
    expect(s.row.note.shown.startsWith(t.loginBusy)).toBe(true);
  });
});

describe("interactive (steps carried by a run)", () => {
  function request(s: ReturnType<typeof setup>, overrides: Partial<InteractiveRequest> = {}) {
    const carried: { session: string; onDone: (ok: boolean, message: string, cancelled: boolean) => void }[] = [];
    const base: InteractiveRequest = {
      id: "telegram",
      displayName: "Telegram",
      t,
      ui: s.row,
      browserLogin: true,
      isRunning: () => false,
      start: () => Promise.resolve({ session: "s1" }),
      carry: (session, onDone) => {
        s.log.push(`carry ${session}`);
        carried.push({ session, onDone });
      },
    };
    return { call: () => s.signIn.interactive({ ...base, ...overrides }), carried };
  }

  it("shows the starting text in the NOTE and leaves the button label alone", async () => {
    const s = setup();
    const pending = deferred<{ session: string }>();
    s.row.button.label = "Connect";
    const { call } = request(s, { start: () => pending.promise });
    const done = call();
    expect(s.row.button.disabled).toBe(true);
    expect(s.row.button.label).toBe("Connect");
    expect(s.row.note.shown).toBe(t.connectStarting);
    expect(s.row.note.tone).toBe("plain");
    pending.resolve({ session: "s1" });
    await done;
  });

  it("says the server address must be saved first, and opens no window for a login that cannot start", async () => {
    const s = setup();
    const { call, carried } = request(s, { start: () => Promise.reject(new SignInError(400, "server_url_missing", "serverUrl")) });
    await call();
    expect(s.row.note.shown).toBe(t.connectNeedsServerUrl);
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.button.disabled).toBe(false);
    expect(s.log.at(-1)).toBe("close");
    expect(carried).toEqual([]);
  });

  it("does nothing when the page already carries a login for this account", async () => {
    const s = setup();
    const { call, carried } = request(s, { isRunning: () => true });
    await call();
    expect(s.row.button.disabled).toBe(false);
    expect(s.row.note.shown).toBe("");
    expect(s.log).toEqual([]);
    expect(carried).toEqual([]);
  });

  it("opens the viewer before the first await when the connector's login is in the browser", async () => {
    const s = setup();
    const { call } = request(s, {
      start: () => {
        s.log.push("request");
        return Promise.resolve({ session: "s1" });
      },
    });
    await call();
    expect(s.log.slice(0, 2)).toEqual(["open " + VIEW, "request"]);
  });

  it("never opens the viewer for a connector whose login is not in the browser (QR or code)", async () => {
    const s = setup();
    const { call, carried } = request(s, { browserLogin: false });
    await call();
    expect(s.log).toEqual(["carry s1"]);
    expect(s.row.note.shown).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    // ...and still closes the viewer at the end, as every end does.
    carried[0]?.onDone(false, "", true);
    expect(s.log).toEqual(["carry s1", "close"]);
  });

  it("never opens the viewer without a web address, even for a browser login", async () => {
    const s = setup({ url: null });
    const { call } = request(s);
    await call();
    expect(s.log).toEqual(["carry s1"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the starting text once started, and carries the session it was given", async () => {
    const s = setup();
    const { call, carried } = request(s);
    await call();
    expect(s.row.note.shown).toBe(t.loginWindowOpen);
    expect(carried.map((entry) => entry.session)).toEqual(["s1"]);
  });

  it("with the window open, writes the window text and no link; a QR login writes nothing", async () => {
    const s = setup();
    const { call } = request(s);
    await call();
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(s.row.note.shown).toBe(t.loginWindowOpen);
  });

  it("blocked window: the hint and the link at once, in the freshly found note", async () => {
    const s = setup({ blockViewer: true });
    const { call } = request(s);
    await call();
    // The hint ends in a space and the link adds another: that is how it is drawn today.
    expect(s.row.note.shown).toBe(`${t.loginViewHint}  [view:${t.loginViewOpen}](${VIEW})`);
  });

  it("window closed later: the hint and the link, once", async () => {
    const s = setup();
    const { call } = request(s);
    await call();
    s.view.open = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    const drawn = `${t.loginViewHint}  [view:${t.loginViewOpen}](${VIEW})`;
    expect(s.row.note.shown).toBe(drawn);
    await vi.advanceTimersByTimeAsync(WATCH_MS * 5);
    expect(s.row.note.shown).toBe(drawn);
  });

  it("finds the note again for the link after a redraw; with the note gone the link is lost and never retried", async () => {
    const s = setup();
    const { call } = request(s);
    await call();
    const fresh = s.row.redraw();
    s.view.open = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS);
    expect(fresh.note.shown).toBe(`${t.loginViewHint}  [view:${t.loginViewOpen}](${VIEW})`);

    const gone = setup();
    const second = request(gone);
    await second.call();
    gone.row.current = { note: null, button: null };
    gone.view.open = false;
    await vi.advanceTimersByTimeAsync(WATCH_MS * 3);
    expect(gone.row.note.shown).toBe(t.loginWindowOpen);
  });

  it("a start that fails: says it failed, closes the window it opened, re-enables the pressed button", async () => {
    const s = setup();
    const { call, carried } = request(s, { start: () => Promise.reject(new Error("offline")) });
    await call();
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(t.connectFailed);
    expect(s.row.button.disabled).toBe(false);
    expect(s.log).toEqual(["open " + VIEW, "close"]);
    expect(carried).toEqual([]);
  });

  it("a start that fails for a connector not in the browser: closes nothing", async () => {
    const s = setup();
    const { call } = request(s, { browserLogin: false, start: () => Promise.reject(new Error("offline")) });
    await call();
    expect(s.log).toEqual([]);
  });

  it("a 409 without a session (another panel session's login): busy, window closed, button re-enabled", async () => {
    const s = setup();
    const { call, carried } = request(s, { start: () => Promise.reject(new SignInError(409, "login_in_progress")) });
    await call();
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.note.shown).toBe(t.connectBusy);
    expect(s.row.button.disabled).toBe(false);
    expect(s.log).toEqual(["open " + VIEW, "close"]);
    expect(carried).toEqual([]);
  });

  it("a 409 with this panel session's own id: resumes that login instead of failing", async () => {
    const s = setup();
    const { call, carried } = request(s, {
      start: () => Promise.reject(new SignInError(409, "login_in_progress", undefined, "earlier")),
    });
    await call();
    expect(carried.map((entry) => entry.session)).toEqual(["earlier"]);
    expect(s.row.note.tone).toBe("plain");
    expect(s.row.button.disabled).toBe(true);
    expect(s.view.open).toBe(true);
  });

  it("another error code with a session is not a resume", async () => {
    const s = setup();
    const { call, carried } = request(s, { start: () => Promise.reject(new SignInError(500, "boom", undefined, "x")) });
    await call();
    expect(s.row.note.shown).toBe(t.connectFailed);
    expect(carried).toEqual([]);
  });

  it("the button stays disabled while the run goes on", async () => {
    const s = setup();
    const { call } = request(s);
    await call();
    expect(s.row.button.disabled).toBe(true);
  });

  describe("when the run ends", () => {
    it("success: stops the watch, closes the viewer, re-enables the fresh button, reloads, then says it is connected", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      const fresh = s.row.redraw();
      fresh.button.disabled = true;
      carried[0]?.onDone(true, "Connected.", false);
      expect(vi.getTimerCount()).toBe(0);
      expect(s.log.slice(-2)).toEqual(["close", "reload telegram"]);
      expect(fresh.button.disabled).toBe(false);
      await flush();
      expect(fresh.note.tone).toBe("ok");
      expect(fresh.note.shown).toBe(t.connectDone);
    });

    it("failure with the run's message: shows it", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      carried[0]?.onDone(false, "bad code", false);
      expect(s.row.note.tone).toBe("bad");
      expect(s.row.note.shown).toBe("bad code");
      expect(s.deps.reload).not.toHaveBeenCalled();
      expect(s.row.button.disabled).toBe(false);
      expect(s.view.open).toBe(false);
    });

    it("failure with no message: says the connection failed", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      carried[0]?.onDone(false, "", false);
      expect(s.row.note.shown).toBe(t.connectFailed);
    });

    it("cancelled: closes the viewer and frees the button, writes nothing and does not reload", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      s.row.note.shown = "as it was";
      s.row.button.disabled = true;
      carried[0]?.onDone(false, "", true);
      expect(s.row.note.shown).toBe("as it was");
      expect(s.row.note.tone).toBe("plain");
      expect(s.row.button.disabled).toBe(false);
      expect(s.deps.reload).not.toHaveBeenCalled();
      expect(s.view.open).toBe(false);
    });

    it("a lost run (the run's own message, e.g. a timeout) is shown like any other failure", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      carried[0]?.onDone(false, t.connectLost, false);
      expect(s.row.note.shown).toBe(t.connectLost);
    });

    it("the row gone at the end: nothing to write, nothing thrown, the viewer still closed", async () => {
      const s = setup();
      const { call, carried } = request(s);
      await call();
      s.row.current = { note: null, button: null };
      expect(() => carried[0]?.onDone(false, "x", false)).not.toThrow();
      expect(s.view.open).toBe(false);
    });
  });
});
