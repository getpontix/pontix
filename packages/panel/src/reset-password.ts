import { statSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { OwnerAccountStore, PasswordError } from "./owner-account.js";

/**
 * `pontix-panel reset-password`: the way back in after a forgotten password.
 *
 * Being able to run it is the proof of ownership, the same one first-run setup
 * asks for: whoever can write the account file could replace it anyway. Unlike
 * deleting the file, it never opens the setup window, so nobody who can read
 * the log gets a chance to claim the panel in between.
 *
 * The running panel needs no restart: it re-reads the file when it changes, and
 * every session made under the old password stops working.
 */
export interface ResetIo {
  /** Whether a person is typing: then the password is asked for twice, unseen. */
  readonly interactive: boolean;
  /** One hidden line, or undefined when the input ended or was interrupted. */
  ask(prompt: string): Promise<string | undefined>;
  out(line: string): void;
  err(line: string): void;
}

const PASSWORD_PROBLEM: Readonly<Record<PasswordError, string>> = {
  password_too_short: "The password needs at least 12 characters.",
  password_too_long: "The password is too long: 1024 characters at most.",
};

/** Returns the exit code. Never prints the password. */
export async function resetPassword(
  store: OwnerAccountStore,
  io: ResetIo,
  env: { readonly passphrase?: string | undefined; readonly uid?: number | undefined } = {},
): Promise<number> {
  const current = store.read();
  if (current.state === "absent") {
    io.err(`There is no account at ${store.path}. Open the panel and create one with the setup code in its log.`);
    return 1;
  }
  if (current.state === "invalid") {
    io.err(
      `The account file ${store.path} cannot be used (${current.reason}), so its password cannot be changed. ` +
        "Delete it and restart the panel to create the account again.",
    );
    return 1;
  }
  // The file is replaced, so it would belong to whoever runs this. Root writing
  // a private file the panel's own user cannot read would lock the owner out.
  const owner = statSync(store.path).uid;
  if (env.uid !== undefined && env.uid !== owner) {
    io.err(`Run this as the user the panel runs as (uid ${owner}, not ${env.uid}): the panel could not read the new file.`);
    return 1;
  }

  if (io.interactive) io.out(`New password for "${current.record.username}" (at least 12 characters). Nothing shows while you type.`);
  const password = await io.ask("New password: ");
  if (password === undefined || password === "") {
    io.err("No password given. Nothing changed.");
    return 1;
  }
  if (io.interactive && (await io.ask("Again: ")) !== password) {
    io.err("The two passwords are not the same. Nothing changed.");
    return 1;
  }
  const result = await store.replacePassword(password);
  if (!result.ok) {
    const problem = result.error in PASSWORD_PROBLEM ? PASSWORD_PROBLEM[result.error as PasswordError] : "The account file changed meanwhile.";
    io.err(`${problem} Nothing changed.`);
    return 1;
  }
  io.out(`Password changed. Sign in as "${result.record.username}"; every open session has to sign in again.`);
  if ((env.passphrase ?? "").trim() !== "") {
    io.out("PONTIX_PANEL_PASSPHRASE is set, so the panel signs in with that passphrase and not with this account until you unset it.");
  }
  return 0;
}

/** The terminal, or a pipe (`docker compose exec -T`), which gives one line and is not asked twice. */
export function terminalIo(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stderr): ResetIo & { close(): void } {
  const interactive = input.isTTY === true;
  // readline echoes what is typed to its output: this one drops it.
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input, output: silent, terminal: interactive });
  // Lines that arrive before they are asked for are kept, not lost: a paste can hold both answers.
  const ready: string[] = [];
  let waiting: ((line: string | undefined) => void) | undefined;
  let closed = false;
  lines.on("line", (line) => {
    const answer = waiting;
    // Cleared here, not after the await: the next line can arrive in the same chunk.
    waiting = undefined;
    if (answer === undefined) ready.push(line);
    else answer(line);
  });
  lines.on("SIGINT", () => lines.close());
  lines.on("close", () => {
    closed = true;
    waiting?.(undefined);
  });
  return {
    interactive,
    ask: async (prompt) => {
      if (interactive) output.write(prompt);
      const line = ready.shift() ?? (closed ? undefined : await new Promise<string | undefined>((resolve) => (waiting = resolve)));
      if (interactive) output.write("\n");
      return line;
    },
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    close: () => lines.close(),
  };
}
