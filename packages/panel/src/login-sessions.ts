import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { encodeQR } from "qr";

/**
 * Interactive logins the page can drive.
 *
 * Each session is one `pontix login <id> --io=json` child. The panel never
 * imports adapter code, so the login runs in the CLI exactly as it does in a
 * terminal and the panel only relays its events and answers. Everything lives
 * in memory: a secret typed in the page goes to the child's stdin and nowhere
 * else, so a panel restart loses nothing worth keeping.
 */

export interface LoginSessionLimits {
  /** The child is killed after this long, whatever it is waiting for. */
  readonly timeoutMs: number;
  /** How long a finished session stays readable, so the page can read its last event. */
  readonly retainMs: number;
  /** Events kept per session. A login says a handful; more is a runaway child. */
  readonly maxEvents: number;
  /** One stdout line. Longer is not the protocol. */
  readonly maxLineBytes: number;
  /** Sessions alive at once, finished ones included. */
  readonly maxSessions: number;
  /** How long a child gets to leave after SIGTERM before it is killed outright. */
  readonly killAfterMs: number;
}

export const DEFAULT_LIMITS: LoginSessionLimits = {
  timeoutMs: 10 * 60_000,
  retainMs: 2 * 60_000,
  maxEvents: 200,
  maxLineBytes: 64 * 1024,
  maxSessions: 16,
  killAfterMs: 5_000,
};

/**
 * Shapes the protocol bounds, named so a limit reads as a decision: a question
 * id is a counter in practice, and a Telegram login token is a few dozen bytes.
 */
const MAX_QUESTION_ID = 40;
const MAX_QR_PAYLOAD = 2_000;
const OVERFLOW = "The login sent more than the panel accepts.";
const UNUSABLE = "The login sent something the panel could not relay.";

/**
 * What the page is shown. No answer ever appears here, and no QR payload. The
 * page imports this type through `web/contract.ts`, so the two sides cannot drift.
 */
export type PublicEvent =
  | { readonly seq: number; readonly type: "say"; readonly text: string }
  | { readonly seq: number; readonly type: "ask"; readonly id: string; readonly prompt: string; readonly secret: boolean }
  | { readonly seq: number; readonly type: "confirm"; readonly id: string; readonly prompt: string }
  | { readonly seq: number; readonly type: "qr"; readonly src: string }
  | { readonly seq: number; readonly type: "done"; readonly ok: boolean; readonly message: string };

export type AnswerOutcome = "sent" | "not_pending" | "bad_value";

interface Session {
  readonly key: string;
  /** The panel session that started it; the only one allowed to read or answer it. */
  readonly owner: string;
  readonly child: ChildProcess;
  readonly events: PublicEvent[];
  /** The QR payloads by event number. They are a login token for a few seconds and never leave as text. */
  readonly payloads: Map<number, string>;
  pending: { readonly id: string; readonly kind: "ask" | "confirm" } | undefined;
  done: boolean;
  timers: NodeJS.Timeout[];
  /** Runs once if the login ends with a stored credential, never otherwise. */
  readonly onSuccess: (() => void) | undefined;
}

/** Every live child of every manager, so one exit handler can reap them all. */
const live = new Set<ChildProcess>();
let exitHooked = false;

function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  // A panel that dies must not leave a login half-done holding a Telegram
  // connection. `exit` handlers are synchronous, which is all a kill needs.
  const reap = (): void => {
    for (const child of live) child.kill("SIGKILL");
  };
  process.once("exit", reap);
  // Node does not emit `exit` for a signal nobody handles, so a stopped panel
  // would leave its children behind. Reaping is synchronous and does not depend
  // on anything else, so it happens first. What follows depends on who else is
  // listening: installing a handler removed Node's default death, so when this
  // was the only one the signal is raised again to restore it (the listener is
  // `once`, hence already gone and not run twice). When another listener exists
  // it owns the shutdown, and re-raising would run it a second time while
  // still suppressing the default, so it is left to finish.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      reap();
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
  }
}

/**
 * The languages a login may be asked to speak: the page's own (`web/i18n.ts`
 * `LOCALES`, pinned equal by a test, since the server cannot import the page's
 * module). A language the connector lacks falls back to English in the CLI.
 */
export const LOGIN_LOCALES = ["en", "es"] as const;

const MAX_TEXT = 4_000;

export class LoginSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly limits: LoginSessionLimits;

  constructor(limits: Partial<LoginSessionLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /**
   * The session id, or why none started.
   *
   * A refusal because the account already has a login running carries that
   * login's id when the same panel session started it, so a page that lost its
   * view of it (a reload, a dropped connection) can pick it up again instead of
   * waiting out the timeout.
   */
  start(
    cli: string,
    args: readonly string[],
    key: string,
    owner: string,
    onSuccess?: () => void,
  ): { session: string } | { error: "login_in_progress"; session?: string } | { error: "too_many_sessions" } {
    for (const [existing, session] of this.sessions) {
      if (session.key === key && !session.done) {
        return session.owner === owner ? { error: "login_in_progress", session: existing } : { error: "login_in_progress" };
      }
    }
    if (this.sessions.size >= this.limits.maxSessions) return { error: "too_many_sessions" };

    hookExit();
    // stderr is drained and dropped: it can carry warnings with paths in them,
    // and the protocol already says everything the page may show.
    const child = spawn(cli, args, { stdio: ["pipe", "pipe", "pipe"] });
    live.add(child);
    // 128 bits of randomness: the id is the only thing that names a session
    // besides the signed-in cookie, so it must not be guessable.
    const id = randomBytes(16).toString("hex");
    const session: Session = { key, owner, child, events: [], payloads: new Map(), pending: undefined, done: false, timers: [], onSuccess };
    this.sessions.set(id, session);

    child.stderr?.resume();
    child.stdin?.on("error", () => {});
    this.readLines(id, session);
    child.once("error", () => this.finish(id, session, false, "The login could not be started."));
    child.once("close", () => {
      live.delete(child);
      for (const timer of session.timers) clearTimeout(timer);
      session.timers = [];
      this.finish(id, session, false, "The login ended unexpectedly.");
    });
    const timeout = setTimeout(() => {
      this.finish(id, session, false, "The login timed out.");
      this.terminate(session);
    }, this.limits.timeoutMs);
    timeout.unref();
    session.timers.push(timeout);
    return { session: id };
  }

  /**
   * The events after `after`, whether the session is over, and which question
   * is waiting (so a page that replays from the start knows the older ones are
   * answered). Undefined for an unknown or expired id, and for another panel
   * session's: a guessed id must not tell the two apart.
   */
  events(id: string, after: number, owner: string): { events: PublicEvent[]; done: boolean; pending?: string } | undefined {
    const session = this.owned(id, owner);
    if (session === undefined) return undefined;
    return {
      events: session.events.filter((event) => event.seq > after),
      done: session.done,
      ...(session.pending === undefined ? {} : { pending: session.pending.id }),
    };
  }

  answer(id: string, questionId: unknown, value: unknown, owner: string): AnswerOutcome | undefined {
    const session = this.owned(id, owner);
    if (session === undefined) return undefined;
    const pending = session.pending;
    if (session.done || pending === undefined || questionId !== pending.id) return "not_pending";
    if (pending.kind === "ask" ? typeof value !== "string" : typeof value !== "boolean") return "bad_value";
    // Cleared first: a second answer to the same question is a replay.
    session.pending = undefined;
    session.child.stdin?.write(`${JSON.stringify({ id: pending.id, value })}\n`);
    return "sent";
  }

  /** Ends the login. Nothing is stored: the CLI stores only on success. */
  cancel(id: string, owner: string): boolean {
    const session = this.owned(id, owner);
    if (session === undefined) return false;
    this.finish(id, session, false, "The login was cancelled.");
    this.terminate(session);
    return true;
  }

  qr(id: string, seq: number, owner: string): string | undefined {
    const payload = this.owned(id, owner)?.payloads.get(seq);
    return payload === undefined ? undefined : encodeQR(payload, "svg");
  }

  private owned(id: string, owner: string): Session | undefined {
    const session = this.sessions.get(id);
    return session !== undefined && session.owner === owner ? session : undefined;
  }

  closeAll(): void {
    for (const session of this.sessions.values()) {
      for (const timer of session.timers) clearTimeout(timer);
      session.timers = [];
      session.done = true;
      session.child.kill("SIGKILL");
    }
    this.sessions.clear();
  }

  private readLines(id: string, session: Session): void {
    let buffer = "";
    session.child.stdout?.setEncoding("utf8");
    session.child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        this.accept(id, session, buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
      if (Buffer.byteLength(buffer) > this.limits.maxLineBytes) {
        buffer = "";
        this.fail(id, session, OVERFLOW);
      }
    });
  }

  private accept(id: string, session: Session, line: string): void {
    if (session.done || line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const event = parsed as Record<string, unknown>;
    const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, MAX_TEXT) : "");
    // One slot is kept back for the `done` event, which must always fit.
    if (session.events.length >= this.limits.maxEvents - 1) {
      this.fail(id, session, OVERFLOW);
      return;
    }
    const seq = session.events.length + 1;
    switch (event["type"]) {
      case "say":
        session.events.push({ seq, type: "say", text: text(event["text"]) });
        break;
      case "ask":
      case "confirm": {
        const questionId = event["id"];
        // Dropping a question would leave the child waiting for an answer the
        // page never sees, so it ends the login instead.
        if (typeof questionId !== "string" || questionId === "" || questionId.length > MAX_QUESTION_ID) {
          this.fail(id, session, UNUSABLE);
          return;
        }
        const kind = event["type"];
        session.pending = { id: questionId, kind };
        session.events.push(
          kind === "ask"
            ? { seq, type: "ask", id: questionId, prompt: text(event["prompt"]), secret: event["secret"] === true }
            : { seq, type: "confirm", id: questionId, prompt: text(event["prompt"]) },
        );
        break;
      }
      case "qr": {
        if (typeof event["payload"] !== "string" || event["payload"] === "" || event["payload"].length > MAX_QR_PAYLOAD) {
          this.fail(id, session, UNUSABLE);
          return;
        }
        // The connector refreshes its token every few seconds and the old one
        // is dead: only the latest is kept, and a superseded image 404s.
        session.payloads.clear();
        session.payloads.set(seq, event["payload"]);
        session.events.push({ seq, type: "qr", src: `/api/login-sessions/${id}/qr?seq=${seq}` });
        break;
      }
      case "done":
        this.finish(id, session, event["ok"] === true, text(event["message"]));
        break;
      default:
        return;
    }
  }

  /** Records the one final event and schedules the session's removal. Later calls do nothing. */
  private finish(id: string, session: Session, ok: boolean, message: string): void {
    if (session.done) return;
    session.done = true;
    session.pending = undefined;
    // A QR token is spent once the login is over.
    session.payloads.clear();
    session.events.push({ seq: session.events.length + 1, type: "done", ok, message });
    if (ok) {
      try {
        session.onSuccess?.();
      } catch {
        // What follows a login is a convenience; it must not undo the login.
      }
    }
    const drop = setTimeout(() => this.sessions.delete(id), this.limits.retainMs);
    drop.unref();
  }

  /** Ends the login with a reason and takes the child down. */
  private fail(id: string, session: Session, message: string): void {
    this.finish(id, session, false, message);
    this.terminate(session);
  }

  /** Closes stdin (the CLI's abort signal), asks it to leave, and kills it if it does not. */
  private terminate(session: Session): void {
    const { child } = session;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.stdin?.end();
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), this.limits.killAfterMs);
    force.unref();
    child.once("close", () => clearTimeout(force));
  }
}
