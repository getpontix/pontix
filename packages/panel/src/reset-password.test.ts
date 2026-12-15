import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountAuth } from "./auth.js";
import { OwnerAccountStore } from "./owner-account.js";
import { resetPassword, terminalIo, type ResetIo } from "./reset-password.js";

const OLD = "the old password";
const NEW = "a brand new password";

let dir: string;
let store: OwnerAccountStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-reset-"));
  store = new OwnerAccountStore(join(dir, "owner.json"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function io(answers: (string | undefined)[], interactive = true): ResetIo & { text(): string; asked: string[] } {
  const said: string[] = [];
  const asked: string[] = [];
  return {
    interactive,
    ask: async (prompt) => {
      asked.push(prompt);
      return answers.shift();
    },
    out: (line) => said.push(line),
    err: (line) => said.push(line),
    text: () => said.join("\n"),
    asked,
  };
}

describe("resetting the password", () => {
  it("changes it under a running panel: the old one and its sessions stop, the new one works, the name stays", async () => {
    await store.create("Ana", OLD);
    const panel = new AccountAuth(new OwnerAccountStore(store.path));
    const session = await panel.signIn({ username: "Ana", password: OLD });
    expect(panel.accepts(session?.cookie)).toBe(true);

    const t = io([NEW, NEW]);
    expect(await resetPassword(store, t)).toBe(0);

    expect(panel.accepts(session?.cookie)).toBe(false);
    expect(await panel.signIn({ username: "Ana", password: OLD })).toBeUndefined();
    expect(await panel.signIn({ username: "Ana", password: NEW })).toBeDefined();
    expect(statSync(store.path).mode & 0o777).toBe(0o600);
    expect(t.text()).toContain('Sign in as "Ana"');
    expect(t.text()).not.toContain(NEW);
  });

  it.each([
    ["the two do not match", [NEW, "another password"], "not the same"],
    ["it is too short", ["short", "short"], "at least 12"],
    ["nothing is typed", [""], "No password given"],
    ["it is interrupted", [undefined], "No password given"],
  ])("changes nothing when %s", async (_name, answers, message) => {
    await store.create("Ana", OLD);
    const before = readFileSync(store.path, "utf8");
    const t = io([...answers]);
    expect(await resetPassword(store, t)).toBe(1);
    expect(t.text()).toContain(message);
    expect(readFileSync(store.path, "utf8")).toBe(before);
  });

  it("asks once when the password comes from a pipe", async () => {
    await store.create("Ana", OLD);
    const t = io([NEW], false);
    expect(await resetPassword(store, t)).toBe(0);
    expect(t.asked).toHaveLength(1);
  });

  it("creates no account when there is none, and does not ask", async () => {
    const t = io([NEW, NEW]);
    expect(await resetPassword(store, t)).toBe(1);
    expect(t.asked).toEqual([]);
    expect(store.read().state).toBe("absent");
  });

  it("leaves an unusable file alone and says what to do", async () => {
    writeFileSync(store.path, "{broken");
    const t = io([NEW, NEW]);
    expect(await resetPassword(store, t)).toBe(1);
    expect(t.text()).toContain("not valid JSON");
    expect(readFileSync(store.path, "utf8")).toBe("{broken");
  });

  it("refuses another user, whose file the panel could not read", async () => {
    await store.create("Ana", OLD);
    chmodSync(store.path, 0o600);
    const t = io([NEW, NEW]);
    expect(await resetPassword(store, t, { uid: statSync(store.path).uid + 1 })).toBe(1);
    expect(t.text()).toContain("Run this as the user the panel runs as");
    expect(t.asked).toEqual([]);
  });

  it("says when a passphrase makes the account unused", async () => {
    await store.create("Ana", OLD);
    const t = io([NEW, NEW]);
    await resetPassword(store, t, { passphrase: "some long passphrase" });
    expect(t.text()).toContain("PONTIX_PANEL_PASSPHRASE is set");
  });
});

describe("the terminal", () => {
  const streams = (isTTY: boolean) => {
    const input = Object.assign(new PassThrough(), { isTTY, setRawMode: () => input }) as unknown as NodeJS.ReadStream & PassThrough;
    const output = new PassThrough() as unknown as NodeJS.WriteStream & PassThrough;
    return { input, output, terminal: terminalIo(input, output) };
  };

  it("never shows what is typed", async () => {
    const { input, output, terminal } = streams(true);
    const first = terminal.ask("New password: ");
    input.write(`${NEW}\r`);
    expect(await first).toBe(NEW);
    terminal.close();
    expect(String(output.read())).toBe("New password: \n");
  });

  it("keeps both answers of one paste", async () => {
    const { input, terminal } = streams(true);
    const first = terminal.ask("");
    input.write(`${NEW}\r${NEW}\r`);
    expect(await first).toBe(NEW);
    expect(await terminal.ask("")).toBe(NEW);
    terminal.close();
  });

  it("ends without an answer when the pipe is empty", async () => {
    const { input, terminal } = streams(false);
    const first = terminal.ask("");
    input.end();
    expect(await first).toBeUndefined();
  });
});
