import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoginPoll } from "./api.js";
import type { LoginEvent } from "./contract.js";
import { LoginRun, MAX_FAILURES, POLL_MS, type RunDeps } from "./login-run.js";

/**
 * The rules of a running login, with a fake clock and a fake panel. The DOM
 * only shows what a run holds, so what matters is tested here: which events
 * were seen, when it is over, and what a refused answer leaves behind.
 */

const say = (seq: number, text = "hi"): LoginEvent => ({ seq, type: "say", text });
const ask = (seq: number, id: string): LoginEvent => ({ seq, type: "ask", id, prompt: "Code?", secret: true });
const done = (seq: number, ok: boolean, message = "bye"): LoginEvent => ({ seq, type: "done", ok, message });

function setup(polls: (Promise<LoginPoll | null> | (() => Promise<LoginPoll | null>))[] = []) {
  const queue = [...polls];
  const afters: number[] = [];
  const deps = {
    poll: vi.fn((_session: string, after: number) => {
      afters.push(after);
      const next = queue.shift();
      if (next === undefined) return Promise.resolve({ events: [], done: false } as LoginPoll);
      return typeof next === "function" ? next() : next;
    }),
    answer: vi.fn<RunDeps["answer"]>(() => Promise.resolve(true)),
    cancel: vi.fn<RunDeps["cancel"]>(() => Promise.resolve(true)),
  };
  const run = new LoginRun("sid", "tok", deps, "lost");
  const finished = vi.fn();
  run.whenDone(finished);
  return { run, deps, afters, finished, queue };
}

const ok = (events: LoginEvent[], pending?: string): Promise<LoginPoll> =>
  Promise.resolve({ events, done: false, ...(pending === undefined ? {} : { pending }) });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("polling", () => {
  it("asks after the last event it has and keeps what it was told", async () => {
    const { run, afters } = setup([ok([say(1), say(2)]), ok([ask(3, "7")], "7")]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(run.events.map((event) => event.seq)).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(afters).toEqual([0, 2]);
    expect(run.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(run.pending).toBe("7");
  });

  it("finishes exactly once, with the login's own verdict, and stops polling", async () => {
    const { run, deps, finished } = setup([ok([say(1), done(2, true, "Connected.")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledWith(true, "Connected.", false);
    expect(deps.poll).toHaveBeenCalledTimes(1);
    // The done event is the result, not a line of the transcript.
    expect(run.events.map((event) => event.type)).toEqual(["say"]);
    run.abandon();
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("tells a late listener what already happened", async () => {
    const { run } = setup([ok([done(1, false, "no")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    const late = vi.fn();
    run.whenDone(late);
    expect(late).toHaveBeenCalledWith(false, "no", false);
  });

  it("reads a forgotten session as the end", async () => {
    const { run, finished } = setup([Promise.resolve(null)]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toHaveBeenCalledWith(false, "lost", false);
  });

  it("gives up after MAX_FAILURES failed polls in a row, and cancels the session it can no longer see", async () => {
    const failing = Array.from({ length: MAX_FAILURES }, () => () => Promise.reject(new Error("down")));
    const { run, deps, finished } = setup(failing);
    run.start();
    await vi.advanceTimersByTimeAsync(POLL_MS * MAX_FAILURES);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledWith(false, "lost", false);
    expect(deps.cancel).toHaveBeenCalledWith("sid", "tok");
    expect(deps.poll).toHaveBeenCalledTimes(MAX_FAILURES);
  });

  it("forgives a failure that does not repeat", async () => {
    const { run, finished } = setup([() => Promise.reject(new Error("blip")), ok([say(1)])]);
    run.start();
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(finished).not.toHaveBeenCalled();
    expect(run.events).toHaveLength(1);
  });

  it("never has two polls in flight, so an event is never drawn twice", async () => {
    let release: (poll: LoginPoll) => void = () => {};
    const slow = new Promise<LoginPoll>((resolve) => (release = resolve));
    const { run, deps } = setup([() => slow]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await run.cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(deps.poll).toHaveBeenCalledTimes(1);
    release({ events: [say(1)], done: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(run.events).toHaveLength(1);
  });
});

describe("answering", () => {
  it("clears the waiting question when the panel takes the answer", async () => {
    const { run, deps } = setup([ok([ask(1, "7")], "7")]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await run.answer("7", "123456");
    expect(deps.answer).toHaveBeenCalledWith("sid", "7", "123456", "tok");
    expect(run.pending).toBeUndefined();
    expect(run.refused).toBeUndefined();
    expect(run.sending).toBeUndefined();
  });

  it("leaves the question open to be sent again when the panel refuses", async () => {
    const { run, deps } = setup([ok([ask(1, "7")], "7")]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    deps.answer.mockResolvedValueOnce(false);
    await run.answer("7", "wrong");
    expect(run.pending).toBe("7");
    expect(run.refused).toBe("7");
    await run.answer("7", "right");
    expect(deps.answer).toHaveBeenLastCalledWith("sid", "7", "right", "tok");
    expect(run.refused).toBeUndefined();
    expect(run.pending).toBeUndefined();
  });

  it("does the same when the request itself fails", async () => {
    const { run, deps } = setup([ok([ask(1, "7")], "7")]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    deps.answer.mockRejectedValueOnce(new Error("offline"));
    await run.answer("7", "x");
    expect(run.refused).toBe("7");
    expect(run.pending).toBe("7");
    expect(run.sending).toBeUndefined();
  });

  it("sends one answer at a time and none after the end", async () => {
    const { run, deps } = setup([ok([ask(1, "7")], "7")]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([run.answer("7", "a"), run.answer("7", "b")]);
    expect(deps.answer).toHaveBeenCalledTimes(1);
    run.abandon();
    await run.answer("7", "c");
    expect(deps.answer).toHaveBeenCalledTimes(1);
  });
});

describe("a poll that was already in flight", () => {
  it("cannot reopen a question answered after it was sent", async () => {
    let release: (poll: LoginPoll) => void = () => {};
    const stale = new Promise<LoginPoll>((resolve) => (release = resolve));
    const { run } = setup([ok([ask(1, "7")], "7"), () => stale]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    // The next poll goes out while the question is still open on the panel...
    await vi.advanceTimersByTimeAsync(POLL_MS);
    // ...the answer is accepted...
    await run.answer("7", "123456");
    expect(run.pending).toBeUndefined();
    // ...and the old poll comes back still describing it as open.
    release({ events: [say(2)], done: false, pending: "7" });
    await vi.advanceTimersByTimeAsync(0);
    expect(run.pending).toBeUndefined();
    // Its events are still good.
    expect(run.events.map((event) => event.seq)).toEqual([1, 2]);
  });
});

describe("outliving a redraw", () => {
  it("keeps its events and pending question when the view is swapped, and tells only the new one", async () => {
    const { run } = setup([ok([say(1), ask(2, "7")], "7"), ok([say(3)])]);
    const before = vi.fn();
    run.onUpdate = before;
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(before).toHaveBeenCalled();

    // The row was redrawn: a new view takes over.
    const after = vi.fn();
    run.onUpdate = after;
    expect(run.events).toHaveLength(2);
    expect(run.pending).toBe("7");
    before.mockClear();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(after).toHaveBeenCalled();
    expect(before).not.toHaveBeenCalled();
    expect(run.events).toHaveLength(3);
  });

  it("is ended, once and with a cancel, when its row is gone", async () => {
    const { run, deps, finished } = setup();
    run.start();
    run.abandon();
    run.abandon();
    expect(deps.cancel).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(finished).toHaveBeenCalledWith(false, "lost", false);
  });

  it("ends only on Cancel's own answer: pressing it asks the panel and the poll reports the end", async () => {
    const { run, deps, finished } = setup([ok([say(1)]), ok([done(2, false, "The login was cancelled.")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await run.cancel();
    expect(deps.cancel).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(run.cancelled).toBe(true);
    expect(finished).toHaveBeenCalledWith(false, "The login was cancelled.", true);
  });

  it("is not a dismissal when the panel did not confirm the cancel", async () => {
    const { run, deps, finished } = setup([ok([say(1)]), ok([done(2, false, "The login ended unexpectedly.")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    deps.cancel.mockResolvedValueOnce(false);
    await run.cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(finished).toHaveBeenCalledWith(false, "The login ended unexpectedly.", false);
  });

  it("keeps a success a success even if Cancel was pressed a moment too late", async () => {
    const { run, finished } = setup([ok([say(1)]), ok([done(2, true, "Connected.")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    await run.cancel();
    // Not a cancel before the login is over, and never one after a success.
    expect(run.cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(run.cancelled).toBe(false);
    expect(finished).toHaveBeenCalledWith(true, "Connected.", false);
  });

  it("reports a failure the login ended by itself as something to show, not to close", async () => {
    const { run, finished } = setup([ok([done(1, false, "Wrong code.")])]);
    run.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(finished).toHaveBeenCalledWith(false, "Wrong code.", false);
  });
});
