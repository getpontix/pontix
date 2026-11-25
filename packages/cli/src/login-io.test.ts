import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createJsonLogin, createTerminalLogin } from "./login-io.js";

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

describe("json login io", () => {
  function jsonHarness() {
    const input = new PassThrough();
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });
    const login = createJsonLogin({ input, output });
    const events = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const answer = (value: unknown) => input.write(`${JSON.stringify(value)}\n`);
    return { input, login, lines, events, answer };
  }

  it("emits one event per line and resolves an ask from its answer", async () => {
    const h = jsonHarness();
    h.login.io.say("hello");
    h.login.io.showQr("tg://login?token=abc");
    const asked = h.login.io.ask("Hash?", { secret: true });
    await tick();

    expect(h.events()).toEqual([
      { type: "say", text: "hello" },
      { type: "qr", payload: "tg://login?token=abc" },
      { type: "ask", id: "1", prompt: "Hash?", secret: true },
    ]);
    h.answer({ id: "1", value: "the-answer" });
    expect(await asked).toBe("the-answer");
    h.login.close();
  });

  it("treats only boolean true as a yes", async () => {
    const h = jsonHarness();
    const yes = h.login.io.confirm("Accept?");
    await tick();
    h.answer({ id: "1", value: true });
    expect(await yes).toBe(true);

    const no = h.login.io.confirm("Again?");
    await tick();
    h.answer({ id: "2", value: false });
    expect(await no).toBe(false);
    h.login.close();
  });

  it("resolves a confirm as no for any answer that is not boolean true, never leaving it waiting", async () => {
    const h = jsonHarness();
    for (const [index, value] of ["yes", "true", 1, null].entries()) {
      const answered = h.login.io.confirm("Accept?");
      await tick();
      h.answer({ id: String(index + 1), value });
      expect(await answered).toBe(false);
    }
    h.login.close();
  });

  it("does not pile up abort listeners across questions", async () => {
    const h = jsonHarness();
    const add = vi.spyOn(h.login.io.signal, "addEventListener");
    const remove = vi.spyOn(h.login.io.signal, "removeEventListener");
    for (let id = 1; id <= 3; id += 1) {
      const asked = h.login.io.ask("Name?");
      await tick();
      h.answer({ id: String(id), value: "v" });
      await asked;
    }
    expect(remove).toHaveBeenCalledTimes(add.mock.calls.length);
    h.login.close();
  });

  it("ignores malformed lines and answers that are not open, and never echoes a value", async () => {
    const h = jsonHarness();
    const asked = h.login.io.ask("Name?");
    await tick();
    h.input.write("not json\n");
    h.input.write("42\n");
    h.answer({ id: "99", value: "stray-secret" });
    h.answer({ id: "1", value: 7 });
    h.answer({ value: "no-id" });
    await tick();
    h.answer({ id: "1", value: "real" });
    expect(await asked).toBe("real");
    // A second answer to the same id has nothing to resolve.
    h.answer({ id: "1", value: "replayed-secret" });
    await tick();

    const written = h.lines.join("\n");
    for (const value of ["stray-secret", "real", "replayed-secret", "no-id"]) expect(written).not.toContain(value);
    h.login.close();
  });

  it("aborts a pending question when the input ends", async () => {
    const h = jsonHarness();
    const asked = h.login.io.ask("Name?");
    await tick();
    h.input.end();

    await expect(asked).rejects.toThrow("Login aborted.");
    expect(h.login.io.signal.aborted).toBe(true);
    await expect(h.login.io.ask("Again?")).rejects.toThrow("Login aborted.");
  });

  it("aborts on demand and writes the done event once", async () => {
    const h = jsonHarness();
    const asked = h.login.io.ask("Name?");
    await tick();
    h.login.abort();
    await expect(asked).rejects.toThrow("Login aborted.");

    h.login.done(false, "Login aborted. Nothing was stored.");
    h.login.done(true, "ignored");
    expect(h.events().filter((event) => event["type"] === "done")).toEqual([
      { type: "done", ok: false, message: "Login aborted. Nothing was stored." },
    ]);
    h.login.close();
  });
});

describe("the locale a login front end reports", () => {
  const streams = () => ({ input: new PassThrough(), output: new PassThrough() });

  it("is English unless told, and says what it was told", () => {
    const terminal = createTerminalLogin({ ...streams(), terminal: false });
    const json = createJsonLogin(streams());
    expect(terminal.io.locale).toBe("en");
    expect(json.io.locale).toBe("en");
    terminal.close();
    json.close();

    const spoken = createJsonLogin({ ...streams(), locale: "es" });
    const typed = createTerminalLogin({ ...streams(), terminal: false, locale: "es" });
    expect(spoken.io.locale).toBe("es");
    expect(typed.io.locale).toBe("es");
    spoken.close();
    typed.close();
  });
});

describe("the terminal's yes, in the reader's language", () => {
  async function typed(locale: string | undefined, answer: string): Promise<{ yes: boolean; shown: string }> {
    const input = new PassThrough();
    let text = "";
    const output = new Writable({
      write(chunk, _e, done) {
        text += String(chunk);
        done();
      },
    });
    const login = createTerminalLogin({ input, output, terminal: false, ...(locale === undefined ? {} : { locale }) });
    const confirmed = login.io.confirm("¿Aceptas?");
    await tick();
    input.write(`${answer}\n`);
    const yes = await confirmed;
    login.close();
    return { yes, shown: text };
  }

  it("hints [s/N] in Spanish and accepts s, si and sí, as well as y and yes", async () => {
    for (const answer of ["s", "S", "si", "Sí", " sí ", "y", "yes"]) {
      const result = await typed("es", answer);
      expect(result.yes, `typed "${answer}"`).toBe(true);
      expect(result.shown).toContain("[s/N]");
    }
    for (const answer of ["", "n", "no", "quizá"]) expect((await typed("es", answer)).yes).toBe(false);
  });

  it("follows a regional code, and keeps English strict and hinted [y/N]", async () => {
    expect((await typed("es-MX", "sí")).yes).toBe(true);
    const english = await typed(undefined, "s");
    expect(english.yes).toBe(false);
    expect(english.shown).toContain("[y/N]");
    expect((await typed("fr", "oui")).yes).toBe(false);
    expect((await typed("constructor", "y")).yes).toBe(true);
  });
});
