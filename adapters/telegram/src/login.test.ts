import type { LoginIO } from "@pontix/core/adapter";
import { describe, expect, it, vi } from "vitest";
import { fakeBackend } from "./fakes.js";
import { REFUSED, RISK_NOTICE, messagesFor, runTelegramLogin } from "./login.js";

function io(answers: string[] = [], confirm = true, locale = "en") {
  const said: string[] = [];
  const asked: { prompt: string; secret: boolean }[] = [];
  const qr: string[] = [];
  const controller = new AbortController();
  const fake: LoginIO = {
    say: (text) => void said.push(text),
    ask: async (prompt, options) => {
      asked.push({ prompt, secret: options?.secret === true });
      return answers.shift() ?? "";
    },
    confirm: vi.fn(async () => confirm),
    showQr: (payload) => void qr.push(payload),
    signal: controller.signal,
    locale,
  };
  return { fake, said, asked, qr, controller };
}

describe("the risk notice", () => {
  it("covers the points the person has to accept", () => {
    expect(RISK_NOTICE).toContain("personal use");
    expect(RISK_NOTICE).toContain("https://core.telegram.org/api/terms");
    expect(RISK_NOTICE).toMatch(/artificial intelligence/);
    expect(RISK_NOTICE).toMatch(/revoked/);
    expect(RISK_NOTICE).toMatch(/other people's data/);
    expect(RISK_NOTICE).toMatch(/No warranty/);
    expect(RISK_NOTICE).toMatch(/your own risk|at your own risk/i);
  });
});

describe("runTelegramLogin", () => {
  it("refuses without acceptance, before asking anything or contacting Telegram", async () => {
    const backend = fakeBackend();
    const t = io([], false);
    await expect(runTelegramLogin(t.fake, {}, backend)).rejects.toThrow(REFUSED);
    expect(t.said[0]).toBe(RISK_NOTICE);
    expect(t.asked).toEqual([]);
    expect(backend.loginByQr).not.toHaveBeenCalled();
  });

  it("asks for the api fields that are missing, the hash as a secret, and returns the three fields", async () => {
    const backend = fakeBackend(undefined, "fresh-session");
    const t = io(["777", "the-hash"]);
    const result = await runTelegramLogin(t.fake, {}, backend);
    expect(result).toEqual({ apiId: "777", apiHash: "the-hash", session: "fresh-session" });
    expect(t.asked).toEqual([
      { prompt: expect.stringContaining("api_id"), secret: false },
      { prompt: expect.stringContaining("api_hash"), secret: true },
    ]);
    expect(t.said.join("\n")).toContain("https://my.telegram.org");
    expect(backend.loginByQr).toHaveBeenCalledWith(expect.objectContaining({ apiId: 777, apiHash: "the-hash" }));
  });

  it("does not ask for what already resolves, and does not mention my.telegram.org", async () => {
    const backend = fakeBackend();
    const t = io();
    const result = await runTelegramLogin(t.fake, { apiId: "5", apiHash: "h" }, backend);
    expect(t.asked).toEqual([]);
    expect(t.said.join("\n")).not.toContain("my.telegram.org");
    expect(result).toMatchObject({ apiId: "5", apiHash: "h" });
  });

  it("asks only for the hash when the id is there", async () => {
    const t = io(["h2"]);
    await runTelegramLogin(t.fake, { apiId: "5" }, fakeBackend());
    expect(t.asked.map((a) => a.prompt)).toEqual([expect.stringContaining("api_hash")]);
  });

  it("rejects an api_id that is not a positive number, before contacting Telegram", async () => {
    const backend = fakeBackend();
    await expect(runTelegramLogin(io(["abc", "h"]).fake, {}, backend)).rejects.toThrow(/api_id/);
    expect(backend.loginByQr).not.toHaveBeenCalled();
  });

  it("shows each QR link, passes the signal, and reads the 2FA password as a secret", async () => {
    const t = io(["pw"]);
    const backend = fakeBackend();
    backend.loginByQr.mockImplementationOnce(async (options) => {
      options.onUrl("tg://login?token=one");
      options.onUrl("tg://login?token=two");
      expect(options.signal).toBe(t.controller.signal);
      expect(await options.password()).toBe("pw");
      options.onInvalidPassword();
      return "s";
    });
    await runTelegramLogin(t.fake, { apiId: "5", apiHash: "h" }, backend);
    expect(t.qr).toEqual(["tg://login?token=one", "tg://login?token=two"]);
    expect(t.asked).toEqual([{ prompt: expect.stringContaining("password"), secret: true }]);
  });

  it("never prints a secret", async () => {
    const t = io(["h-secret"]);
    await runTelegramLogin(t.fake, { apiId: "5" }, fakeBackend(undefined, "s-secret"));
    const printed = [...t.said, ...t.qr].join("\n");
    expect(printed).not.toContain("h-secret");
    expect(printed).not.toContain("s-secret");
  });

  it("propagates a failed sign-in", async () => {
    const backend = fakeBackend();
    backend.loginByQr.mockRejectedValueOnce(new Error("aborted"));
    await expect(runTelegramLogin(io().fake, { apiId: "5", apiHash: "h" }, backend)).rejects.toThrow("aborted");
  });
});

describe("the login in the reader's language", () => {
  it("says everything in Spanish for es, and in English for any other language", async () => {
    const spanish = io(["777", "the-hash", "pw"], true, "es");
    const backend = fakeBackend();
    backend.loginByQr.mockImplementationOnce(async (options) => {
      await options.password();
      options.onInvalidPassword();
      return "s";
    });
    await runTelegramLogin(spanish.fake, {}, backend);
    const printed = spanish.said.join("\n");
    expect(printed).toContain("Antes de conectar Telegram");
    expect(printed).toContain("Necesitas tu propio api_id");
    expect(printed).toContain("Vincular dispositivo de escritorio");
    expect(printed).toContain("Esa contraseña no fue aceptada");
    expect(spanish.asked.map((a) => a.prompt)).toEqual([
      "api_id (un número):",
      "api_hash:",
      "Contraseña de verificación en dos pasos:",
    ]);
    expect(printed).not.toMatch(/Before you connect|You need your own/);

    for (const other of ["en", "fr", "de-DE", ""]) {
      const t = io(["777", "h"], true, other);
      await runTelegramLogin(t.fake, {}, fakeBackend());
      expect(t.said[0]).toBe(RISK_NOTICE);
    }
  });

  it("follows a regional code to its language", () => {
    expect(messagesFor("es-MX")).toBe(messagesFor("es"));
    expect(messagesFor("ES_ar")).toBe(messagesFor("es"));
    expect(messagesFor("pt-BR")).toBe(messagesFor("en"));
  });

  it("reads a missing or odd locale as English, and a prototype key as no language at all", () => {
    for (const odd of [undefined, null, 5, {}, "constructor", "__proto__", "toString"]) {
      expect(messagesFor(odd)).toBe(messagesFor("en"));
    }
  });

  it("runs in English under a CLI too old to say the locale", async () => {
    const t = io(["777", "h"]);
    const old = { ...t.fake } as { locale?: string };
    delete old.locale;
    await runTelegramLogin(old as LoginIO, {}, fakeBackend());
    expect(t.said[0]).toBe(RISK_NOTICE);
  });

  it("keeps Telegram's two quotations verbatim in English inside the Spanish notice", () => {
    const notice = messagesFor("es").notice;
    expect(notice).toContain('"the development, enhancement or deployment of artificial intelligence"');
    expect(notice).toContain('"discontinue your access to Telegram API"');
    expect(notice).toContain("https://core.telegram.org/api/terms");
  });

  it("is neutral Spanish, without voseo", () => {
    const all = Object.values(messagesFor("es")).join("\n");
    expect(all).not.toMatch(/(?<!\p{L})(vos|tenés|podés|querés|aceptás|leé|mantené|sabés)(?!\p{L})/iu);
  });

  it("refuses and fails in Spanish too", async () => {
    const t = io([], false, "es");
    await expect(runTelegramLogin(t.fake, {}, fakeBackend())).rejects.toThrow("No aceptado");
    await expect(runTelegramLogin(io(["abc", "h"], true, "es").fake, {}, fakeBackend())).rejects.toThrow("entero positivo");
  });
});
