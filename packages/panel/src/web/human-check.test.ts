import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInError, type HumanCheckPoll } from "./api.js";
import { createHumanCheck, HUMAN_CHECK_POLL_MS } from "./human-check.js";
import { format as fmt, STRINGS } from "./i18n.js";
import type { ButtonView, NoteView, Tone, Ui } from "./signin.js";

/** The human-check flow with a fake page, viewer and clock, as `signin.test.ts` does for sign-ins. */

const t = STRINGS.en;
const VIEW = "http://localhost:6080/vnc.html";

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
  appendLink(): void {}
  appendViewLink(): void {}
}

class FakeButton implements ButtonView {
  disabled = false;
  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
  }
  setLabel(): void {}
}

/** The row, which a reload redraws: the notice (and its button) is gone, the note stays. */
class FakeRow implements Ui {
  note = new FakeNote();
  button = new FakeButton();
  buttonThere = true;
  freshNote(): NoteView | null {
    return this.note;
  }
  freshButton(): ButtonView | null {
    return this.buttonThere ? this.button : null;
  }
}

function setup(url: string | null = VIEW) {
  const log: string[] = [];
  const row = new FakeRow();
  const flow = createHumanCheck({
    viewer: {
      url: () => url,
      open: (address) => void log.push(`open ${address}`),
      close: () => void log.push("close"),
      isOpen: () => true,
    },
    reload: async (id) => {
      log.push(`reload ${id}`);
      row.buttonThere = false;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const polls: Array<HumanCheckPoll | null | Error> = [];
  const request = (start: () => Promise<{ session: string }> = async () => ({ session: "s1" })) => ({
    id: "iryo",
    displayName: "Iryo",
    t,
    ui: row,
    start,
    poll: async () => {
      const next = polls.length === 0 ? { state: "running" as const } : (polls.shift() as HumanCheckPoll | null | Error);
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { flow, row, log, polls, request };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("passing a human check from the page", () => {
  it("opens the viewer with the click and says what it waits for", async () => {
    const s = setup();
    const done = s.flow.run(s.request());

    expect(s.log).toEqual([`open ${VIEW}`]);
    expect(s.row.note.shown).toBe(t.humanCheckWaiting);
    expect(s.row.button.disabled).toBe(true);
    s.polls.push({ state: "cancelled" });
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await done;
  });

  it("closes the viewer and redraws the list when the check is done, and says so", async () => {
    const s = setup();
    s.polls.push({ state: "running" }, { state: "done" });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS * 2);
    await done;

    expect(s.log).toEqual([`open ${VIEW}`, "close", "reload iryo"]);
    expect(s.row.note.shown).toBe(fmt(t.humanCheckDone, { a: "Iryo" }));
    expect(s.row.note.tone).toBe("ok");
  });

  it("closes no viewer when it never opened one", async () => {
    const s = setup(null);
    s.polls.push({ state: "done" });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await done;

    expect(s.log).toEqual(["reload iryo"]);
  });

  it.each([
    ["timeout", { state: "timeout" as const }, t.humanCheckTimeout, "bad"],
    ["cancelled", { state: "cancelled" as const }, t.humanCheckCancelled, "plain"],
    ["failed with a reason", { state: "failed" as const, message: "Could not reach the browser" }, `${t.humanCheckFailed} (Could not reach the browser)`, "bad"],
    ["failed without one", { state: "failed" as const }, t.humanCheckFailed, "bad"],
  ])("closes the viewer and says so when it ends %s", async (_label, poll, text, tone) => {
    const s = setup();
    s.polls.push(poll);
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await done;

    expect(s.log).toEqual([`open ${VIEW}`, "close"]);
    expect(s.row.note.shown).toBe(text);
    expect(s.row.note.tone).toBe(tone);
    expect(s.row.button.disabled).toBe(false);
  });

  it.each([
    ["check_in_progress", t.humanCheckBusy],
    ["not_supported", t.humanCheckUnsupported],
    ["http_500", t.humanCheckFailed],
  ])("says %s and closes the viewer it opened when the check does not start", async (code, text) => {
    const s = setup();
    await s.flow.run(s.request(() => Promise.reject(new SignInError(409, code))));

    expect(s.log).toEqual([`open ${VIEW}`, "close"]);
    expect(s.row.note.shown).toBe(text);
    expect(s.row.note.tone).toBe("bad");
    expect(s.row.button.disabled).toBe(false);
  });

  it("opens no window when the browser is on this machine", async () => {
    const s = setup(null);
    s.polls.push({ state: "done" });
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await done;

    expect(s.log).not.toContain(`open ${VIEW}`);
    expect(s.log.some((entry) => entry.startsWith("open"))).toBe(false);
  });

  it("starts only one check at a time for a connector", async () => {
    const s = setup();
    const start = vi.fn(async () => ({ session: "s1" }));
    const first = s.flow.run(s.request(start));
    await s.flow.run(s.request(start));

    expect(start).toHaveBeenCalledTimes(1);
    s.polls.push({ state: "done" });
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await first;
  });

  it("gives up when the session is gone", async () => {
    const s = setup();
    s.polls.push(null);
    const done = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS);
    await done;

    expect(s.row.note.shown).toBe(t.humanCheckLost);
    expect(s.log).toEqual([`open ${VIEW}`, "close"]);
  });

  it("rides out a dropped poll or two, and gives up on a connection that stays down", async () => {
    const s = setup();
    s.polls.push(new Error("offline"), new Error("offline"), { state: "done" });
    const recovered = s.flow.run(s.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS * 3);
    await recovered;
    expect(s.row.note.shown).toBe(fmt(t.humanCheckDone, { a: "Iryo" }));

    const down = setup();
    down.polls.push(...Array.from({ length: 5 }, () => new Error("offline")));
    const lost = down.flow.run(down.request());
    await vi.advanceTimersByTimeAsync(HUMAN_CHECK_POLL_MS * 5);
    await lost;
    expect(down.row.note.shown).toBe(t.humanCheckLost);
  });
});
