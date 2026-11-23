import {
  RateLimiter,
  createLogger,
  defineAdapter,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
} from "@pontix/core";
import { describe, expect, it } from "vitest";
import { ModuleAccounts } from "./module-accounts.js";
import { ModuleRuntime } from "./runtime.js";

/**
 * A module switched off while a credential reload is still logging in.
 *
 * Both interleavings are made deterministic by holding `createSession` on a
 * gate: the test decides when the login finishes, so it can switch the module
 * off in the middle of it.
 */
const logger = createLogger("error", "probe");
const store: CredentialSource = { get: (_module, field) => (field === "password" ? "secret" : undefined) };

function gated(log: string[]) {
  let release: () => void = () => undefined;
  let gate: Promise<void> | undefined;
  const adapter: Adapter<AdapterSession> = defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
    },
    tools: [],
    async createSession() {
      const n = log.filter((line) => line.startsWith("open")).length + 1;
      log.push(`open:${n}`);
      if (gate !== undefined) await gate;
      return {
        async healthcheck() {},
        async close() {
          log.push(`close:${n}`);
        },
      };
    },
  });
  return {
    adapter,
    hold: () => {
      gate = new Promise<void>((resolve) => (release = resolve));
    },
    release: () => release(),
  };
}

describe("retiring a module while a login is in flight", () => {
  it("closes an account that was still opening when the module was retired", async () => {
    const log: string[] = [];
    const probe = gated(log);
    const accounts = new ModuleAccounts(probe.adapter, {}, new RateLimiter(60), logger);

    probe.hold();
    const syncing = accounts.sync(store, "default", false);
    await Promise.resolve();
    await accounts.retire();
    probe.release();
    await syncing;

    expect(log).toEqual(["open:1", "close:1"]);
    expect(accounts.serving()).toBe(false);
  });

  it("closes the session a reload opened for a runtime that was retired meanwhile", async () => {
    const log: string[] = [];
    const probe = gated(log);
    const runtime = await ModuleRuntime.open(probe.adapter, {}, store, new RateLimiter(60), logger);

    probe.hold();
    const reloading = runtime.reload(store);
    await Promise.resolve();
    await runtime.retire();
    probe.release();
    const result = await reloading;

    expect(result.swapped).toBe(false);
    expect(log).toEqual(["open:1", "open:2", "close:1", "close:2"]);
  });
});
