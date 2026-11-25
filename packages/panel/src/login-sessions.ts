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

/** What the page is shown. No answer ever appears here, and no QR payload. */
export type PublicEvent =
  | { readonly seq: number; readonly type: "say"; readonly text: string }
  | { readonly seq: number; readonly type: "ask"; readonly id: string; readonly prompt: string; readonly secret: boolean }
  | { readonly seq: number; readonly type: "confirm"; readonly id: string; readonly prompt: string }
  | { readonly seq: number; readonly type: "qr"; readonly src: string }
  | { readonly seq: number; readonly type: "done"; readonly ok: boolean; readonly message: string };

export type AnswerOutcome = "sent" | "not_pending" | "bad_value";

interface Session {
  readonly key: string;
  readonly child: ChildProcess;
  readonly events: PublicEvent[];
  /** The QR payloads by event number. They are a login token for a few seconds and never leave as text. */
  readonly payloads: Map<number, string>;
  pending: { readonly id: string; readonly kind: "ask" | "confirm" } | undefined;
  done: boolean;
  timers: NodeJS.Timeout[];
}

/** Every live child of every manager, so one exit handler can reap them all. */
const live = new Set<ChildProcess>();
let exitHooked = false;

function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  // A panel that dies must not leave a login half-done holding a Telegram
  // connection. `exit` handlers are synchronous, which is all a kill needs.
  process.once("exit", () => {
    for (const child of live) child.kill("SIGKILL");
  });
}

const MAX_TEXT = 4_000;

export class LoginSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly limits: LoginSessionLimits;

  constructor(limits: Partial<LoginSessionLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** The session id, or why none started. */
  start(cli: string, args: readonly string[], key: string): { session: string } | { error: "login_in_progress" | "too_many_sessions" } {
    for (const session of this.sessions.values()) {
      if (session.key === key && !session.done) return { error: "login_in_progress" };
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
    const session: Session = { key, child, events: [], payloads: new Map(), pending: undefined, done: false, timers: [] };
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

  /** The events after `after` and whether the session is over; undefined for an unknown or expired id. */
  events(id: string, after: number): { events: PublicEvent[]; done: boolean } | undefined {
    const session = this.sessions.get(id);
    if (session === undefined) return undefined;
    return { events: session.events.filter((event) => event.seq > after), done: session.done };
  }

  answer(id: string, questionId: unknown, value: unknown): AnswerOutcome | undefined {
    const session = this.sessions.get(id);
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
  cancel(id: string): boolean {
    const session = this.sessions.get(id);
    if (session === undefined) return false;
    this.finish(id, session, false, "The login was cancelled.");
    this.terminate(session);
    return true;
  }

  qr(id: string, seq: number): string | undefined {
    const payload = this.sessions.get(id)?.payloads.get(seq);
    return payload === undefined ? undefined : encodeQR(payload, "svg");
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
      if (buffer.length > this.limits.maxLineBytes) {
        buffer = "";
        this.finish(id, session, false, "The login sent more than the panel accepts.");
        this.terminate(session);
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
    if (session.events.length >= this.limits.maxEvents - 1) {
      this.finish(id, session, false, "The login sent more than the panel accepts.");
      this.terminate(session);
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
        if (typeof questionId !== "string" || questionId.length > 40) return;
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
        if (typeof event["payload"] !== "string" || event["payload"] === "" || event["payload"].length > 2_000) return;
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
    const drop = setTimeout(() => this.sessions.delete(id), this.limits.retainMs);
    drop.unref();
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
