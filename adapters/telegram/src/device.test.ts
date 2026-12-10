import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the library that records how each client is built. Hoisted
// because `mtcute.ts` imports the library lazily, at call time.
const built = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock("./node-runtime.js", () => ({
  MemoryStorage: class {},
  tl: { RpcError: { is: () => false } },
  TelegramClient: class {
    constructor(options: Record<string, unknown>) {
      built.push(options);
    }
    importSession = async (): Promise<void> => undefined;
    exportSession = async (): Promise<string> => "exported";
    signInQr = async (): Promise<void> => undefined;
    destroy = async (): Promise<void> => undefined;
  },
}));

const { mtcuteBackend } = await import("./mtcute.js");

// The account lists every session by the device name it announced (Settings >
// Devices). Both clients must say "Pontix", or one of them shows up as the
// library's default and the owner cannot tell what holds it.
describe("the device identity", () => {
  beforeEach(() => {
    built.length = 0;
  });

  const identity = { deviceModel: "Pontix", systemVersion: "MCP connector", appVersion: "Pontix" };

  it("is announced by the client that connects with a stored session", async () => {
    await mtcuteBackend.connect({ apiId: 1, apiHash: "h", session: "s" });
    expect(built).toHaveLength(1);
    expect(built[0]?.["initConnectionOptions"]).toEqual(identity);
  });

  it("is announced by the client that signs in with a QR code", async () => {
    await mtcuteBackend.loginByQr({
      apiId: 1,
      apiHash: "h",
      onUrl: () => undefined,
      password: async () => "",
      onInvalidPassword: () => undefined,
      signal: new AbortController().signal,
    });
    expect(built).toHaveLength(1);
    expect(built[0]?.["initConnectionOptions"]).toEqual(identity);
  });
});
