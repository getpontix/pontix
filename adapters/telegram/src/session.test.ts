import { describe, expect, it } from "vitest";
import { TelegramRpcError } from "./port.js";
import { fakeBackend, fakeContext, fakePort } from "./fakes.js";
import { createTelegramSession, parseApiId } from "./session.js";

describe("parseApiId", () => {
  it.each(["12345", " 987 "])("accepts %j", (value) => {
    expect(parseApiId(value)).toBe(Number(value));
  });
  it.each([undefined, "", "0", "-5", "12.5", "abc", "1e3", "12 34"])("refuses %j", (value) => {
    expect(() => parseApiId(value)).toThrowError(expect.objectContaining({ code: "auth_required" }));
  });
});

describe("createTelegramSession", () => {
  it("connects with the credentials, the api id as a number", async () => {
    const backend = fakeBackend();
    await createTelegramSession(fakeContext().context, backend);
    expect(backend.connect).toHaveBeenCalledWith({ apiId: 12345, apiHash: "hash", session: "session-1" });
  });

  it("refuses to start with an invalid api id or a missing field, without connecting", async () => {
    const backend = fakeBackend();
    await expect(
      createTelegramSession(fakeContext({ apiId: "x", apiHash: "h", session: "s" }).context, backend),
    ).rejects.toMatchObject({ code: "auth_required" });
    await expect(
      createTelegramSession(fakeContext({ apiId: "1", apiHash: "h", session: "" }).context, backend),
    ).rejects.toMatchObject({ code: "auth_required" });
    expect(backend.connect).not.toHaveBeenCalled();
  });

  it("maps a failed connection", async () => {
    const backend = fakeBackend();
    backend.connect.mockRejectedValueOnce(new TelegramRpcError("AUTH_KEY_UNREGISTERED"));
    await expect(createTelegramSession(fakeContext().context, backend)).rejects.toMatchObject({ code: "auth_failed" });
  });

  it("healthcheck asks who we are, through the limiter", async () => {
    const port = fakePort();
    const { context, acquire } = fakeContext();
    const session = await createTelegramSession(context, fakeBackend(port));
    await session.healthcheck();
    expect(port.me).toHaveBeenCalledOnce();
    expect(acquire).toHaveBeenCalledOnce();
  });

  it("a failing healthcheck reports the mapped error", async () => {
    const port = fakePort({ me: async () => Promise.reject(new TelegramRpcError("SESSION_REVOKED")) });
    const session = await createTelegramSession(fakeContext().context, fakeBackend(port));
    await expect(session.healthcheck()).rejects.toMatchObject({ code: "auth_failed" });
  });

  describe("close", () => {
    it("does not persist an unchanged session, and destroys the client", async () => {
      const port = fakePort();
      const { context, persistCredential } = fakeContext();
      const session = await createTelegramSession(context, fakeBackend(port));
      await session.close();
      expect(persistCredential).not.toHaveBeenCalled();
      expect(port.close).toHaveBeenCalledOnce();
    });

    it("persists a changed session before destroying", async () => {
      const port = fakePort({ exportSession: async () => "session-2" });
      const { context, persistCredential } = fakeContext();
      const session = await createTelegramSession(context, fakeBackend(port));
      await session.close();
      expect(persistCredential).toHaveBeenCalledWith("session", "session-2");
      expect(port.close).toHaveBeenCalledOnce();
    });

    it("swallows a failing persist, still destroys, and never logs the session", async () => {
      const port = fakePort({ exportSession: async () => "session-2" });
      const { context, persistCredential, warn } = fakeContext();
      persistCredential.mockRejectedValueOnce(new Error("disk full"));
      const session = await createTelegramSession(context, fakeBackend(port));
      await expect(session.close()).resolves.toBeUndefined();
      expect(port.close).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("session-2");
    });

    it("swallows a failing export and a failing destroy", async () => {
      const port = fakePort({
        exportSession: async () => Promise.reject(new Error("no auth key")),
        close: async () => Promise.reject(new Error("boom")),
      });
      const session = await createTelegramSession(fakeContext().context, fakeBackend(port));
      await expect(session.close()).resolves.toBeUndefined();
    });
  });
});
