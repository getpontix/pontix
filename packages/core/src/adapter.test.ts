import { describe, expect, it } from "vitest";
import { defineAdapter, type AdapterCategory, type AdapterSession, type LoginIO } from "./adapter.js";

describe("the interactive login contract", () => {
  const io: LoginIO = {
    say: () => undefined,
    ask: async (_prompt, options) => (options?.secret === true ? "secret" : "plain"),
    confirm: async () => true,
    showQr: () => undefined,
    signal: new AbortController().signal,
    locale: "en",
  };

  it("lets a messaging connector declare an interactive login that returns declared fields", async () => {
    const category: AdapterCategory = "messaging";
    const adapter = defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category,
      credentials: {
        fields: [{ name: "token", env: "PONTIX_PROBE_TOKEN", description: "t", secret: true, required: true }],
      },
      async interactiveLogin(login, current) {
        // `current` has a key per declared field, undefined when unresolved.
        const have = current["token"];
        return { token: have ?? (await login.ask("Token:", { secret: true })) };
      },
      tools: [],
      async createSession() {
        return { async healthcheck() {}, async close() {} };
      },
    });

    expect(await adapter.interactiveLogin?.(io, { token: undefined })).toEqual({ token: "secret" });
    expect(await adapter.interactiveLogin?.(io, { token: "kept" })).toEqual({ token: "kept" });
  });

  it("is optional: a connector without one declares nothing", () => {
    const adapter = defineAdapter<AdapterSession>({
      id: "plain",
      displayName: "Plain",
      homepage: "https://example.test",
      sourceKind: "official_api",
      category: "other",
      credentials: { fields: [] },
      tools: [],
      async createSession() {
        return { async healthcheck() {}, async close() {} };
      },
    });
    expect(adapter.interactiveLogin).toBeUndefined();
  });
});
