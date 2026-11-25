import { createInterface } from "node:readline/promises";
import { Writable, type Readable } from "node:stream";
import { encodeQR } from "qr";
import type { LoginIO } from "@pontix/core";

/**
 * The terminal behind `pontix login` for a connector that signs in
 * interactively. Kept apart from `login.ts` so it can be driven by fake streams.
 */

export interface TerminalLoginOptions {
  readonly input: Readable;
  readonly output: Writable;
  /**
   * Whether `input` is a terminal. Decides if readline echoes what is typed
   * (and so whether there is anything to mute for a secret); defaults to
   * `input.isTTY`.
   */
  readonly terminal?: boolean;
  /** What `LoginIO.locale` reports. */
  readonly locale?: string;
}

/** What a login talks through: a terminal for a person, JSON lines for a program. */
export interface LoginFrontEnd {
  readonly io: LoginIO;
  /** Aborts `io.signal`, as Ctrl-C does. */
  abort(): void;
  /** Releases the input stream. Call once the login is over. */
  close(): void;
}

/**
 * What a person may type to mean yes, and the hint that says so, by language.
 * Anything else, an empty answer included, is a no. English is always accepted
 * as well: a Spanish reader who types `y` meant yes.
 */
const CONFIRM: Readonly<Record<string, { readonly hint: string; readonly yes: ReadonlySet<string> }>> = {
  en: { hint: "[y/N]", yes: new Set(["y", "yes"]) },
  es: { hint: "[s/N]", yes: new Set(["s", "si", "sí", "y", "yes"]) },
};

function confirmFor(locale: string): { readonly hint: string; readonly yes: ReadonlySet<string> } {
  const language = locale.toLowerCase().split(/[-_]/)[0] as string;
  return Object.hasOwn(CONFIRM, language) ? (CONFIRM[language] as { hint: string; yes: ReadonlySet<string> }) : (CONFIRM["en"] as { hint: string; yes: ReadonlySet<string> });
}

export function createTerminalLogin(options: TerminalLoginOptions): LoginFrontEnd {
  const controller = new AbortController();
  let muted = false;
  // Everything readline writes goes through this, so a secret can be typed
  // without its characters reaching the screen. The prompt is written to the
  // real output directly, before muting.
  const echo = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) options.output.write(chunk);
      done();
    },
  });
  const terminal =
    options.terminal ?? (options.input as { isTTY?: boolean }).isTTY === true;
  const rl = createInterface({ input: options.input, output: echo, terminal });
  // In a terminal, readline captures Ctrl-C itself rather than the process
  // receiving a signal, and does nothing with it unless somebody listens.
  rl.on("SIGINT", () => controller.abort());
  // The input ending mid-question (a closed pipe) must not leave it pending.
  let released = false;
  rl.on("close", () => {
    if (!released) controller.abort();
  });

  const ask = async (prompt: string, askOptions?: { secret?: boolean }): Promise<string> => {
    if (controller.signal.aborted) throw new Error("Login aborted.");
    options.output.write(prompt.endsWith(" ") ? prompt : `${prompt} `);
    const secret = askOptions?.secret === true;
    muted = secret;
    try {
      return await rl.question("", { signal: controller.signal });
    } catch {
      throw new Error("Login aborted.");
    } finally {
      muted = false;
      // The newline the person's Enter would have echoed.
      if (secret) options.output.write("\n");
    }
  };

  const io: LoginIO = {
    say: (text) => void options.output.write(`${text}\n`),
    ask,
    async confirm(prompt) {
      const { hint, yes } = confirmFor(options.locale ?? "en");
      const answer = await ask(`${prompt} ${hint}`);
      return yes.has(answer.trim().toLowerCase());
    },
    showQr(payload) {
      options.output.write(`${encodeQR(payload, "ascii")}\n${payload}\n`);
    },
    signal: controller.signal,
    locale: options.locale ?? "en",
  };

  return { io, abort: () => controller.abort(), close: () => {
      released = true;
      rl.close();
    },
  };
}

export interface JsonLoginOptions {
  readonly input: Readable;
  readonly output: Writable;
  /** What `LoginIO.locale` reports. */
  readonly locale?: string;
}

export interface JsonLogin extends LoginFrontEnd {
  /** Ends the exchange with the one `done` event. Later calls do nothing. */
  done(ok: boolean, message: string): void;
  /** Calls back once everything written so far has been handed to the output. */
  flush(callback: () => void): void;
}

/**
 * The machine front end of an interactive login: `pontix login <id> --io=json`.
 *
 * Events leave as one JSON object per line on `output`; answers arrive the same
 * way on `input`:
 *
 * - `{"type":"say","text":"…"}`
 * - `{"type":"ask","id":"1","prompt":"…","secret":true}` answered by
 *   `{"id":"1","value":"…"}`
 * - `{"type":"confirm","id":"2","prompt":"…"}` answered by
 *   `{"id":"2","value":true}`; any value other than boolean `true` (a string,
 *   `false`, `null`) is a no, matching the terminal, where anything but an
 *   explicit yes is. A confirm is never left waiting on a mistyped answer.
 * - `{"type":"qr","payload":"…"}`
 * - `{"type":"done","ok":true,"message":"…"}`, always last.
 *
 * A value typed as an answer is handed to the adapter and goes nowhere else: it
 * is never written back, logged or put in an error. A line that is not an
 * answer to a question currently open is dropped, so a stray or replayed one
 * cannot crash the login or answer something it was not meant for.
 */
export function createJsonLogin(options: JsonLoginOptions): JsonLogin {
  const controller = new AbortController();
  const rl = createInterface({ input: options.input, terminal: false });
  const pending = new Map<string, { kind: "ask" | "confirm"; settle: (value: string | boolean) => void }>();
  let nextId = 1;
  let finished = false;
  let released = false;

  const emit = (event: Record<string, unknown>): void => {
    options.output.write(`${JSON.stringify(event)}\n`);
  };

  const abort = (): void => {
    controller.abort();
    pending.clear();
  };

  rl.on("line", (line) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const { id, value } = parsed as { id?: unknown; value?: unknown };
    if (typeof id !== "string") return;
    const open = pending.get(id);
    if (open === undefined) return;
    // A question needs a string; a confirm takes anything, and only `true` is yes.
    if (open.kind === "ask" && typeof value !== "string") return;
    pending.delete(id);
    open.settle(value as string | boolean);
  });
  // The input ending mid-question must not leave it pending.
  rl.on("close", () => {
    if (!released) abort();
  });

  const question = <T extends string | boolean>(kind: "ask" | "confirm", event: Record<string, unknown>): Promise<T> => {
    if (controller.signal.aborted) return Promise.reject(new Error("Login aborted."));
    const id = String(nextId++);
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(new Error("Login aborted."));
      // Removed once answered, so a long login does not pile up listeners.
      pending.set(id, {
        kind,
        settle: (value) => {
          controller.signal.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
      });
      controller.signal.addEventListener("abort", onAbort, { once: true });
      emit({ ...event, type: kind, id });
    });
  };

  const io: LoginIO = {
    say: (text) => emit({ type: "say", text }),
    ask: (prompt, askOptions) => question<string>("ask", { prompt, secret: askOptions?.secret === true }),
    confirm: async (prompt) => (await question<boolean>("confirm", { prompt })) === true,
    showQr: (payload) => emit({ type: "qr", payload }),
    signal: controller.signal,
    locale: options.locale ?? "en",
  };

  return {
    io,
    abort,
    close: () => {
      released = true;
      rl.close();
    },
    flush: (callback) => void options.output.write("", callback),
    done: (ok, message) => {
      if (finished) return;
      finished = true;
      emit({ type: "done", ok, message });
    },
  };
}
