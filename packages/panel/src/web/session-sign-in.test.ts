import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInError } from "./api.js";
import { format as fmt, STRINGS } from "./i18n.js";
import { createSessionSignIn, needsBrowserSession, SESSION_SIGN_IN_POLL_MS, SESSION_SIGN_IN_TIMEOUT_MS, type TestAnswer } from "./session-sign-in.js";
import type { ButtonView, NoteView, Tone, Ui } from "./signin.js";

/** The no-session wait of a connection test, with a fake page, viewer and clock. */

const t = STRINGS.en;
const VIEW = "http://localhost:6080/vnc.html";

class FakeNote implements NoteView {
  shown = "";
  tone: Tone = "plain";
  viewLinks: string[] = [];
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
  appendLink(): void {}
  appendViewLink(href: string): void {
    this.viewLinks.push(href);
  }
}
const button: ButtonView = { setDisabled: () => undefined, setLabel: () => undefined };

function setup(url: string | null = VIEW) {
  const log: string[] = [];
  const note = new FakeNote();
  const ui: Ui = { note, button, freshNote: () => note, freshButton: () => button };
  let open = false;
  const flow = createSessionSignIn({
    viewer: {
      url: () => url,
      open: (address) => {
        log.push(`open ${address}`);
        open = true;
      },
      close: () => {
        log.push("close");
        open = false;
      },
      isOpen: () => open,
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const answers: Array<TestAnswer | Error> = [];
  const shown: TestAnswer[] = [];
  const request = (openPage: () => Promise<void> = async () => void log.push("page")) => ({
    key: "masmovil/",
    displayName: "MásMóvil",
    t,
    ui,
    open: openPage,
    retest: async () => {
      log.push("retest");
      const next = answers.shift() ?? { ok: false, code: "auth_required" };
      if (next instanceof Error) throw next;
      return next;
    },
    show: (answer: TestAnswer) => void shown.push(answer),
  });
  return { flow, note, log, answers, shown, request, closeWindow: () => void (open = false) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a connection test that finds no session", () => {
  it("opens the page, then the viewer with a link, and says what to do", async () => {
    const s = setup();
    s.answers.push({ ok: true });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(0);

    expect(s.log).toEqual(["page", `open ${VIEW}`]);
    expect(s.note.shown).toContain(fmt(t.sessionSignInWaiting, { a: "MásMóvil" }));
    expect(s.note.viewLinks).toEqual([VIEW]);
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS);
    await done;
  });

  it("tests again until the session exists, then closes the viewer and shows the answer", async () => {
    const s = setup();
    s.answers.push({ ok: false, code: "auth_required" }, { ok: false, code: "auth_required" }, { ok: true });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS * 3);
    await done;

    expect(s.log).toEqual(["page", `open ${VIEW}`, "retest", "retest", "retest", "close"]);
    expect(s.shown).toEqual([{ ok: true }]);
  });

  it("shows any other failure as the normal verdict and stops", async () => {
    const s = setup();
    s.answers.push({ ok: false, code: "network" });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS);
    await done;

    expect(s.shown).toEqual([{ ok: false, code: "network" }]);
    expect(s.log.at(-1)).toBe("close");
  });

  it("stops waiting after the deadline", async () => {
    const s = setup();
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_TIMEOUT_MS + SESSION_SIGN_IN_POLL_MS);
    await done;

    expect(s.note.shown).toBe(t.sessionSignInTimeout);
    expect(s.shown).toEqual([]);
    expect(s.log.filter((entry) => entry === "retest")).toHaveLength(SESSION_SIGN_IN_TIMEOUT_MS / SESSION_SIGN_IN_POLL_MS);
  });

  it("stops when the owner closes the viewer without a session, after one last test", async () => {
    const s = setup();
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(0);
    s.closeWindow();
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS);
    await done;

    expect(s.log.filter((entry) => entry === "retest")).toHaveLength(1);
    expect(s.note.shown).toBe(t.sessionSignInClosed);
  });

  it("still takes a session that exists when the viewer is closed", async () => {
    const s = setup();
    s.answers.push({ ok: true });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(0);
    s.closeWindow();
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS);
    await done;

    expect(s.shown).toEqual([{ ok: true }]);
  });

  it("gives up after tests that keep failing to run", async () => {
    const s = setup();
    s.answers.push(new Error("503"), new Error("503"), new Error("503"));
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS * 3);
    await done;

    expect(s.note.shown).toBe(t.checkFailed);
    expect(s.note.tone).toBe("bad");
  });

  it("says the Pontix browser is needed when there is no viewer, and opens nothing", async () => {
    const s = setup(null);
    await s.flow.run(s.request());

    expect(s.log).toEqual([]);
    expect(s.note.shown).toBe(fmt(t.sessionSignInUnsupported, { a: "MásMóvil" }));
    expect(s.note.tone).toBe("bad");
  });

  it("says the same when the panel has no browser service", async () => {
    const s = setup();
    await s.flow.run(
      s.request(async () => {
        throw new SignInError(501, "not_supported");
      }),
    );

    expect(s.log).toEqual([]);
    expect(s.note.shown).toBe(fmt(t.sessionSignInUnsupported, { a: "MásMóvil" }));
  });

  it("says the browser could not be opened when it does not answer", async () => {
    const s = setup();
    await s.flow.run(
      s.request(async () => {
        throw new SignInError(502, "browser_unreachable");
      }),
    );

    expect(s.note.shown).toBe(t.sessionSignInFailed);
    expect(s.log).toEqual([]);
  });

  it("does not start a second wait for the same test", async () => {
    const s = setup();
    s.answers.push({ ok: true });
    const first = s.flow.run(s.request());
    await s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(SESSION_SIGN_IN_POLL_MS);
    await first;

    expect(s.log.filter((entry) => entry === "page")).toHaveLength(1);
  });
});

describe("which test answers open the browser", () => {
  it("is auth_required on a browserAuth connector", () => {
    expect(needsBrowserSession({ ok: false, code: "auth_required" }, { browserSignIn: "https://x.test" })).toBe(true);
  });

  it("is not a connector with typed credentials, whatever it answers", () => {
    expect(needsBrowserSession({ ok: false, code: "auth_required" }, {})).toBe(false);
    expect(needsBrowserSession({ ok: false, code: "auth_required" }, undefined)).toBe(false);
  });

  it("is not another failure, nor a pass, on a browserAuth connector", () => {
    expect(needsBrowserSession({ ok: false, code: "network" }, { browserSignIn: "https://x.test" })).toBe(false);
    expect(needsBrowserSession({ ok: true }, { browserSignIn: "https://x.test" })).toBe(false);
  });
});

describe("the strings", () => {
  it("are neutral Spanish with tú in the sign-in prompt", () => {
    expect(STRINGS.es.sessionSignInWaiting).toBe(
      "Inicia sesión en {a} en el navegador de Pontix que se acaba de abrir. La prueba se repetirá sola cuando hayas iniciado sesión.",
    );
  });
});
