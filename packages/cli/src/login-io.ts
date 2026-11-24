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
}

export interface TerminalLogin {
  readonly io: LoginIO;
  /** Aborts `io.signal`, as Ctrl-C does. */
  abort(): void;
  /** Releases the input stream. Call once the login is over. */
  close(): void;
}

/** What a person may type to mean yes. Anything else, an empty answer included, is a no. */
const YES = new Set(["y", "yes"]);

export function createTerminalLogin(options: TerminalLoginOptions): TerminalLogin {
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
      const answer = await ask(`${prompt} [y/N]`);
      return YES.has(answer.trim().toLowerCase());
    },
    showQr(payload) {
      options.output.write(`${encodeQR(payload, "ascii")}\n${payload}\n`);
    },
    signal: controller.signal,
  };

  return { io, abort: () => controller.abort(), close: () => {
      released = true;
      rl.close();
    },
  };
}
