import type { LoginPoll } from "./api.js";
import type { LoginEvent } from "./contract.js";

/**
 * One running interactive login, as the page keeps it.
 *
 * It lives apart from the row it is drawn in, and that is the point: the page
 * redraws its modules view for reasons of its own (an update check answering,
 * another row's action reloading), and a login that belonged to the row's
 * elements would die with each redraw. The run polls and answers on its own;
 * whatever view is attached just shows what it holds.
 *
 * No DOM here, so the rules (cursor, finishing once, giving up, a refused
 * answer) are tested with a fake clock.
 */

export const POLL_MS = 1000;
/** Failed polls in a row before the page stops believing the panel will answer. */
export const MAX_FAILURES = 5;

export interface RunDeps {
  poll(session: string, after: number): Promise<LoginPoll | null>;
  answer(session: string, questionId: string, value: string | boolean, token: string | null): Promise<boolean>;
  /** True when the panel confirmed it ended the login. */
  cancel(session: string, token: string | null): Promise<boolean>;
}

export class LoginRun {
  /** Every event so far, in order: a view attached late draws them all. */
  readonly events: LoginEvent[] = [];
  /** The question the login is waiting on, as the panel last said. */
  pending: string | undefined;
  /** The question whose answer is on its way. */
  sending: string | undefined;
  /** The question whose last answer was refused, until it is sent again. */
  refused: string | undefined;
  result: { readonly ok: boolean; readonly message: string } | undefined;
  /** Whether the operator pressed Cancel and the panel confirmed it. See `cancelled`. */
  private cancelConfirmed = false;
  /** Told to redraw. Set by whichever view is attached; none is fine. */
  onUpdate: (() => void) | undefined;

  private after = 0;
  private failures = 0;
  /** One poll in flight at a time: two would fetch the same events twice. */
  private polling = false;
  /** Counts accepted answers, so a poll can tell it started before one. */
  private answered = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly finishers: ((ok: boolean, message: string, cancelled: boolean) => void)[] = [];

  constructor(
    readonly session: string,
    private readonly token: string | null,
    private readonly deps: RunDeps,
    /** What to say when the panel stops answering or forgets the session. */
    private readonly lostMessage: string,
  ) {}

  /**
   * Whether this login ended because the operator cancelled it: the one rule
   * for what counts as a dismissal. A login that finished first (a success
   * above all) keeps its own result, and none is a cancel before it is over.
   */
  get cancelled(): boolean {
    return this.cancelConfirmed && this.result?.ok === false;
  }

  /** Called once, when the login is over, however it ended. */
  whenDone(callback: (ok: boolean, message: string, cancelled: boolean) => void): void {
    if (this.result !== undefined) callback(this.result.ok, this.result.message, this.cancelled);
    else this.finishers.push(callback);
  }

  start(): void {
    void this.tick();
  }

  /** Sends an answer. A refusal or a failure leaves the question open to be sent again. */
  async answer(questionId: string, value: string | boolean): Promise<void> {
    if (this.result !== undefined || this.sending !== undefined) return;
    this.sending = questionId;
    this.refused = undefined;
    this.onUpdate?.();
    let accepted = false;
    try {
      accepted = await this.deps.answer(this.session, questionId, value, this.token);
    } catch {
      accepted = false;
    }
    this.sending = undefined;
    if (accepted) {
      this.pending = undefined;
      this.answered += 1;
    } else this.refused = questionId;
    this.onUpdate?.();
    // Soon, not at the next tick: the next question is usually already there.
    if (accepted) this.pollSoon(50);
  }

  /** The operator pressed Cancel. The panel reports the end on the next poll. */
  async cancel(): Promise<void> {
    if (this.result !== undefined) return;
    try {
      // Only a confirmed cancel makes the end a dismissal: if the request
      // failed, the login may still be running and the poll says what became of it.
      if (await this.deps.cancel(this.session, this.token)) this.cancelConfirmed = true;
    } catch {
      // Told to stop either way; the poll below finds out what happened.
    }
    this.pollSoon(50);
  }

  /** The row is gone: nobody can answer this any more, so it is ended. */
  abandon(): void {
    if (this.result !== undefined) return;
    this.stopTimer();
    void this.deps.cancel(this.session, this.token).catch(() => {});
    this.finish(false, this.lostMessage);
  }

  private async tick(): Promise<void> {
    if (this.result !== undefined || this.polling) return;
    this.polling = true;
    const answeredAtStart = this.answered;
    try {
      const batch = await this.deps.poll(this.session, this.after);
      if (this.result !== undefined) return;
      this.failures = 0;
      if (batch === null) {
        this.finish(false, this.lostMessage);
        return;
      }
      // A poll sent before an answer was accepted still describes the question
      // as open, and applying it would re-enable a question already answered.
      // Its events are still good; the next poll settles `pending`.
      if (this.answered === answeredAtStart) this.pending = batch.pending;
      for (const event of batch.events) {
        this.after = Math.max(this.after, event.seq);
        if (event.type === "done") {
          this.finish(event.ok, event.message);
          return;
        }
        this.events.push(event);
      }
      this.onUpdate?.();
    } catch {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        // The panel may still be running the login, and while it is the same
        // account cannot connect again: say so, best effort.
        void this.deps.cancel(this.session, this.token).catch(() => {});
        this.finish(false, this.lostMessage);
        return;
      }
    } finally {
      this.polling = false;
    }
    this.pollSoon(POLL_MS);
  }

  private pollSoon(ms: number): void {
    if (this.result !== undefined) return;
    this.stopTimer();
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private stopTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private finish(ok: boolean, message: string): void {
    if (this.result !== undefined) return;
    this.stopTimer();
    this.pending = undefined;
    this.result = { ok, message };
    this.onUpdate?.();
    for (const finisher of this.finishers.splice(0)) finisher(ok, message, this.cancelled);
  }
}
