import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PontixError,
  RateLimiter,
  SecretStore,
  defineAdapter,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type createLogger,
} from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeWriter } from "./credentials.js";
import { ModuleAccounts } from "./module-accounts.js";
import type { CredentialWriter } from "./persist.js";

/**
 * An adapter handing a rotated credential back through its context.
 *
 * Real `SecretStore` files and real `ModuleAccounts.sync` calls, with the store
 * re-opened for every sync exactly as the credential watcher does: the point is
 * that an account's own write must not read as a change to that watcher.
 */
const KEY = "k".repeat(32);
let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-persist-"));
  path = join(dir, "secrets.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fresh = () => SecretStore.open(path, KEY);

function fakeLogger() {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { logger, typed: logger as unknown as ReturnType<typeof createLogger> };
}

interface Probe {
  readonly adapter: Adapter<AdapterSession>;
  /** One entry per session opened, in order. */
  readonly contexts: AdapterContext[];
}

function probe(onOpen?: (context: AdapterContext, n: number) => Promise<void>): Probe {
  const contexts: AdapterContext[] = [];
  const adapter = defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        { name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true },
        { name: "token", env: "PONTIX_PROBE_TOKEN", description: "", secret: true, required: false },
      ],
    },
    tools: [],
    async createSession(context) {
      contexts.push(context);
      await onOpen?.(context, contexts.length);
      return { async healthcheck() {}, async close() {} };
    },
  });
  return { adapter, contexts };
}

function accounts(adapter: Adapter<AdapterSession>, env: NodeJS.ProcessEnv = {}, writer?: () => CredentialWriter | undefined) {
  const log = fakeLogger();
  const set = new ModuleAccounts(adapter, env, new RateLimiter(600), log.typed, {
    writer: writer ?? storeWriter({ secretsPath: path, secretKey: KEY }),
  });
  return { set, ...log };
}

describe("persistCredential", () => {
  it("lands in the store for the primary account", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set, logger } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    await contexts[0]?.persistCredential("token", "rotated");

    expect(fresh().get("probe", "token")).toBe("rotated");
    expect(fresh().get("probe", "token", "work")).toBeUndefined();
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain("rotated");
    expect(logger.info).toHaveBeenCalledWith("credential saved", { adapter: "probe", field: "token" });
  });

  it("lands in the named account's own slot", async () => {
    const seed = fresh();
    seed.set("probe", "password", "pw");
    seed.set("probe", "password", "work-pw", "work");
    const { adapter, contexts } = probe();
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);
    expect(contexts).toHaveLength(2);

    const work = contexts.find((context) => context.credentials["password"] === "work-pw");
    await work?.persistCredential("token", "work-rotated");

    expect(fresh().get("probe", "token", "work")).toBe("work-rotated");
    expect(fresh().get("probe", "token")).toBeUndefined();
  });

  it("throws for a field the adapter did not declare", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    await accounts(adapter).set.sync(fresh(), "default", false);

    await expect(contexts[0]?.persistCredential("nope", "x")).rejects.toThrow(/not a credential probe declared/);
    expect(fresh().fieldsFor("probe")).toEqual(["password"]);
  });

  it("refuses a field whose value came from the environment, and leaves the store alone", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set, logger } = accounts(adapter, { PONTIX_PROBE_TOKEN: "from-env" });
    await set.sync(fresh(), "default", false);
    expect(contexts[0]?.credentials["token"]).toBe("from-env");

    await contexts[0]?.persistCredential("token", "rotated");

    expect(fresh().get("probe", "token")).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("comes from the environment"), {
      adapter: "probe",
      field: "token",
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("rotated");
  });

  it("does nothing when the value is the one the account already holds", async () => {
    fresh().set("probe", "password", "pw");
    fresh().set("probe", "token", "same");
    const { adapter, contexts } = probe();
    const writer = { set: vi.fn() };
    await accounts(adapter, {}, () => writer).set.sync(fresh(), "default", false);

    await contexts[0]?.persistCredential("token", "same");

    expect(writer.set).not.toHaveBeenCalled();
  });

  it("warns instead of failing when there is no store to write to", async () => {
    const { adapter, contexts } = probe();
    const { set, logger } = accounts(adapter, { PONTIX_PROBE_PASSWORD: "pw" }, () => undefined);
    await set.sync(undefined, "default", false);

    await expect(contexts[0]?.persistCredential("token", "rotated")).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no credential store"), {
      adapter: "probe",
      field: "token",
    });
  });

  it("throws for an empty value", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    await accounts(adapter).set.sync(fresh(), "default", false);

    await expect(contexts[0]?.persistCredential("token", "")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("logs and carries on when the store cannot be written", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const writer = {
      set: vi.fn(() => {
        throw new Error("lock timeout");
      }),
    };
    const { set, logger } = accounts(adapter, {}, () => writer);
    await set.sync(fresh(), "default", false);

    await expect(contexts[0]?.persistCredential("token", "rotated")).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("could not be written"), {
      adapter: "probe",
      field: "token",
      problem: "lock timeout",
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("rotated");
  });

  it("saves a field that is not in the environment, even when no store existed at connect", async () => {
    const { adapter, contexts } = probe();
    const { set } = accounts(adapter, { PONTIX_PROBE_PASSWORD: "pw" });
    await set.sync(undefined, "default", false);
    // The store comes into being after the module connected.
    fresh().set("other", "x", "y");

    await contexts[0]?.persistCredential("token", "rotated");

    expect(fresh().get("probe", "token")).toBe("rotated");
  });

  it("refuses once the module is retired", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set, logger } = accounts(adapter);
    await set.sync(fresh(), "default", false);
    await set.retire();

    await contexts[0]?.persistCredential("token", "rotated");

    expect(fresh().get("probe", "token")).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no longer being served"), expect.anything());
  });

  it("refuses for an account that was removed", async () => {
    const seed = fresh();
    seed.set("probe", "password", "pw");
    seed.set("probe", "password", "work-pw", "work");
    const { adapter, contexts } = probe();
    const { set, logger } = accounts(adapter);
    await set.sync(fresh(), "default", false);
    const work = contexts.find((context) => context.credentials["password"] === "work-pw");

    fresh().forget("probe", "password", "work");
    await set.sync(fresh(), "default", false);
    await work?.persistCredential("token", "rotated");

    expect(fresh().get("probe", "token", "work")).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no longer being served"), expect.anything());
  });

  it("reads a missing or unopenable store file as no store", () => {
    expect(storeWriter({ secretsPath: path, secretKey: KEY })()).toBeUndefined();
    expect(storeWriter({ secretsPath: undefined, secretKey: KEY })()).toBeUndefined();
    fresh().set("probe", "password", "pw");
    expect(storeWriter({ secretsPath: path, secretKey: "another-key-of-at-least-32-characters" })()).toBeUndefined();
  });
});

describe("a write-back is not a credential change", () => {
  it("does not log the account in again because of its own write", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    await contexts[0]?.persistCredential("token", "rotated");
    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(1);
  });

  it("still logs in again when somebody else changes the same field", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    await contexts[0]?.persistCredential("token", "rotated");
    fresh().set("probe", "token", "pasted-in-the-panel");
    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(2);
    expect(contexts[1]?.credentials["token"]).toBe("pasted-in-the-panel");
  });

  it("does not hide a change to another field that landed beside the write", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe();
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    await contexts[0]?.persistCredential("token", "rotated");
    fresh().set("probe", "password", "new-pw");
    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(2);
    expect(contexts[1]?.credentials["password"]).toBe("new-pw");
    expect(contexts[1]?.credentials["token"]).toBe("rotated");
  });

  it("takes a write made while the session is still being created as its own", async () => {
    fresh().set("probe", "password", "pw");
    const { adapter, contexts } = probe((context) => context.persistCredential("token", "minted-at-login"));
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(1);
    expect(fresh().get("probe", "token")).toBe("minted-at-login");
  });

  it("takes a write made while a reload is logging in as that session's own", async () => {
    fresh().set("probe", "password", "pw");
    // The second login is the reload; it rotates the token as it signs in.
    const { adapter, contexts } = probe((context, n) =>
      n === 2 ? context.persistCredential("token", "minted-on-reload") : Promise.resolve(),
    );
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    fresh().set("probe", "password", "new-pw");
    await set.sync(fresh(), "default", true);
    expect(contexts).toHaveLength(2);

    await set.sync(fresh(), "default", true);
    expect(contexts).toHaveLength(2);
    expect(fresh().get("probe", "token")).toBe("minted-on-reload");
  });

  it("does not let a reload that failed alter what the working session holds", async () => {
    fresh().set("probe", "password", "pw");
    // The reload's session saves a token, then its login fails.
    const { adapter, contexts } = probe(async (context, n) => {
      if (n !== 2) return;
      await context.persistCredential("token", "from-the-failed-login");
      throw new PontixError("upstream_unavailable", "down", { upstreamStatus: 503 });
    });
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    fresh().set("probe", "password", "new-pw");
    expect(await set.sync(fresh(), "default", true)).toBe(true);
    // The store now differs from what the working session holds, so the next
    // tick tries again and the session that succeeds starts from the stored token.
    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(3);
    expect(contexts[2]?.credentials["token"]).toBe("from-the-failed-login");
  });

  it("makes the new session pick up a token the outgoing session rotated during the reload", async () => {
    fresh().set("probe", "password", "pw");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { adapter, contexts } = probe((_context, n) => (n === 2 ? gate : Promise.resolve()));
    const { set } = accounts(adapter);
    await set.sync(fresh(), "default", false);

    fresh().set("probe", "password", "new-pw");
    const reloading = set.sync(fresh(), "default", true);
    await vi.waitFor(() => expect(contexts).toHaveLength(2));
    // Still the serving session, and it rotates its token while the new one logs in.
    await contexts[0]?.persistCredential("token", "rotated-by-old");
    release();
    await reloading;
    expect(contexts[1]?.credentials["token"]).toBeUndefined();

    await set.sync(fresh(), "default", true);

    expect(contexts).toHaveLength(3);
    expect(contexts[2]?.credentials["token"]).toBe("rotated-by-old");
    await set.sync(fresh(), "default", true);
    expect(contexts).toHaveLength(3);
  });
});
