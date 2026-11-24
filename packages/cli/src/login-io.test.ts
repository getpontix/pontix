import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createTerminalLogin } from "./login-io.js";

function harness(terminal: boolean) {
  const input = new PassThrough();
  let text = "";
  const output = new Writable({
    write(chunk, _e, done) {
      text += String(chunk);
      done();
    },
  });
  const login = createTerminalLogin({ input, output, terminal });
  return { input, login, written: () => text };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("terminal login io", () => {
  it("echoes an ordinary answer but never a secret", async () => {
    const h = harness(true);

    const plain = h.login.io.ask("Name:");
    await tick();
    h.input.write("visible-value\n");
    expect(await plain).toBe("visible-value");
    expect(h.written()).toContain("visible-value");

    const secret = h.login.io.ask("Hash:", { secret: true });
    await tick();
    h.input.write("hunter2-secret\n");
    expect(await secret).toBe("hunter2-secret");
    expect(h.written()).not.toContain("hunter2-secret");
    expect(h.written()).toContain("Hash:");
    h.login.close();
  });

  it("returns what was typed when the input is not a terminal", async () => {
    const h = harness(false);
    const answer = h.login.io.ask("Code:");
    await tick();
    h.input.write("12345\n");
    expect(await answer).toBe("12345");
    h.login.close();
  });

  it("treats only an explicit yes as a yes", async () => {
    for (const [typed, expected] of [
      ["y", true],
      ["YES", true],
      [" yes ", true],
      ["", false],
      ["n", false],
      ["no", false],
      ["sure", false],
    ] as const) {
      const h = harness(false);
      const confirmed = h.login.io.confirm("Accept the risk?");
      await tick();
      h.input.write(`${typed}\n`);
      expect(await confirmed, `typed "${typed}"`).toBe(expected);
      expect(h.written()).toContain("Accept the risk? [y/N]");
      h.login.close();
    }
  });

  it("prints a paragraph on its own line", () => {
    const h = harness(false);
    h.login.io.say("Hello there");
    expect(h.written()).toBe("Hello there\n");
    h.login.close();
  });

  it("renders a QR code and the raw payload", () => {
    const h = harness(false);
    h.login.io.showQr("tg://login?token=abc");
    const out = h.written();
    expect(out).toContain("tg://login?token=abc");
    // More than the payload line: the code itself is drawn with block characters.
    expect(out.split("\n").length).toBeGreaterThan(10);
    h.login.close();
  });

  it("aborts the signal and a pending question when told to", async () => {
    const h = harness(false);
    const pending = h.login.io.ask("Code:");
    await tick();
    h.login.abort();
    await expect(pending).rejects.toThrow("Login aborted.");
    expect(h.login.io.signal.aborted).toBe(true);
    await expect(h.login.io.ask("Again:")).rejects.toThrow("Login aborted.");
    h.login.close();
  });

  it("aborts on Ctrl-C typed into a terminal", async () => {
    const h = harness(true);
    const pending = h.login.io.ask("Code:");
    await tick();
    h.input.write("\u0003");
    await expect(pending).rejects.toThrow("Login aborted.");
    expect(h.login.io.signal.aborted).toBe(true);
  });
});
