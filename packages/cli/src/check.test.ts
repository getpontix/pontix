import { PontixError, defineAdapter, type Adapter, type AdapterSession } from "@pontix/core";
import { describe, expect, it, vi } from "vitest";
import { BrowserPool } from "@pontix/mcp-runtime";
import { checkModule } from "./check.js";

/**
 * A check exists to answer one question before a restart: do these credentials
 * work? What matters is that it answers *which* problem — a rejected password
 * and a service having a bad afternoon need different things done about them,
 * and from a failed restart they look identical.
 */
function probe(behaviour: {
  readonly onCreate?: () => void;
  readonly onCheck?: () => void;
  readonly closed?: string[];
  readonly required?: boolean;
}): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields:
        behaviour.required === true
          ? [
              {
                name: "password",
                env: "PONTIX_PROBE_PASSWORD",
                description: "",
                secret: true,
                required: true,
              },
            ]
          : [],
    },
    tools: [],
    async createSession() {
      behaviour.onCreate?.();
      return {
        async healthcheck() {
          behaviour.onCheck?.();
        },
        async close() {
          behaviour.closed?.push("closed");
        },
      };
    },
  });
}

describe("checking whether a connector's login works", () => {
  it("says so plainly when it does", async () => {
    const report = await checkModule(probe({}), {}, undefined, "error");

    expect(report).toEqual({ module: "probe", ok: true });
  });

  it("carries the code, which is the part worth acting on", async () => {
    // Four different fixes hide behind "it did not work".
    for (const code of ["auth_failed", "upstream_unavailable", "upstream_changed"] as const) {
      const report = await checkModule(
        probe({
          onCheck: () => {
            throw new PontixError(code, "no");
          },
        }),
        {},
        undefined,
        "error",
      );

      expect(report.ok, code).toBe(false);
      expect(report.code, code).toBe(code);
    }
  });

  it("says which half failed, because the code cannot", async () => {
    // `AuthSession` reports a refused login as `auth_required` — correct from
    // inside a running server, where somebody has to act and retrying is
    // pointless. Told to whoever just typed a password it reads as "your
    // password is missing", which is the opposite of what happened. Only this
    // function knows: an absent field throws before anything is sent.
    const refused = await checkModule(
      probe({
        onCheck: () => {
          throw new PontixError("auth_required", "the service said no");
        },
      }),
      {},
      undefined,
      "error",
    );
    const absent = await checkModule(probe({ required: true }), {}, undefined, "error");

    expect(refused.code).toBe("auth_required");
    expect(refused.stage).toBe("login");
    expect(absent.code).toBe("auth_required");
    expect(absent.stage).toBe("credentials");
  });

  it("reports a missing credential as one, without opening a session", async () => {
    let created = false;
    const report = await checkModule(
      probe({ required: true, onCreate: () => { created = true; } }),
      {},
      undefined,
      "error",
    );

    expect(report.code).toBe("auth_required");
    expect(created).toBe(false);
  });

  it("reads the store before the environment, like serve does", async () => {
    // A check that answered about different credentials than the ones that
    // would be served is worse than no check.
    const store = { get: (module: string, field: string) => (module === "probe" && field === "password" ? "from-store" : undefined) };
    let seen: string | undefined;
    const adapter = probe({ required: true });
    const withCapture: Adapter<AdapterSession> = {
      ...adapter,
      async createSession(context) {
        seen = context.credentials["password"];
        return adapter.createSession(context);
      },
    };

    const report = await checkModule(withCapture, { PONTIX_PROBE_PASSWORD: "from-env" }, store, "error");

    expect(report.ok).toBe(true);
    expect(seen).toBe("from-store");
  });

  it("closes the session even when the check failed", async () => {
    // It opened something. A button somebody presses repeatedly must not leak
    // one upstream session per press.
    const closed: string[] = [];
    await checkModule(
      probe({
        closed,
        onCheck: () => {
          throw new PontixError("auth_failed", "no");
        },
      }),
      {},
      undefined,
      "error",
    );

    expect(closed).toEqual(["closed"]);
  });

  it("never lets a broken close replace the verdict", async () => {
    const adapter = probe({});
    const brittle: Adapter<AdapterSession> = {
      ...adapter,
      async createSession(context) {
        const session = await adapter.createSession(context);
        return {
          healthcheck: session.healthcheck,
          async close() {
            throw new Error("cleanup exploded");
          },
        };
      },
    };

    await expect(checkModule(brittle, {}, undefined, "error")).resolves.toMatchObject({ ok: true });
  });
});

describe("checking another account", () => {
  it("reads that account's credentials and names it in the report", async () => {
    const store = {
      get: (_module: string, field: string, account?: string) =>
        field === "password" ? (account === undefined ? "primary-pw" : `${account}-pw`) : undefined,
    };
    let seen: string | undefined;
    const adapter = probe({ required: true });
    const withCapture: Adapter<AdapterSession> = {
      ...adapter,
      async createSession(context) {
        seen = context.credentials["password"];
        return adapter.createSession(context);
      },
    };

    const report = await checkModule(withCapture, {}, store, "error", "work");

    expect(seen).toBe("work-pw");
    expect(report).toEqual({ module: "probe", account: "work", ok: true });
  });

  it("names the account in a failure too, and reads FIELD__ACCOUNT from the environment", async () => {
    const missing = await checkModule(probe({ required: true }), {}, undefined, "error", "work");
    expect(missing).toMatchObject({ account: "work", ok: false, stage: "credentials" });
    expect(missing.problem).toMatch(/for account "work"/);

    const found = await checkModule(probe({ required: true }), { PONTIX_PROBE_PASSWORD__WORK: "x" }, undefined, "error", "work");
    expect(found.ok).toBe(true);
  });
});

describe("a credential the login rotates", () => {
  /** A connector that, on healthcheck, swaps its token the way a refresh grant can. */
  function rotating(): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: {
        fields: [{ name: "token", env: "PONTIX_PROBE_TOKEN", description: "", secret: true, required: true }],
      },
      tools: [],
      async createSession(context) {
        return {
          async healthcheck() {
            await context.persistCredential("token", "rotated");
            await context.persistCredential("undeclared", "x");
          },
          async close() {},
        };
      },
    });
  }
  const stored = (value: string | undefined) => ({ get: () => value });

  it("is saved to the store, as the one check can write", async () => {
    const writer = { set: vi.fn() };

    const report = await checkModule(rotating(), {}, stored("old"), "error", undefined, writer);

    // The undeclared field is refused by the same rule a server applies, and fails the check.
    expect(writer.set).toHaveBeenCalledWith("probe", "token", "rotated");
    expect(report.ok).toBe(false);
  });

  it("is saved under the right account", async () => {
    const writer = { set: vi.fn() };

    await checkModule(rotating(), {}, stored("old"), "error", "work", writer);

    expect(writer.set).toHaveBeenCalledWith("probe", "token", "rotated", "work");
  });

  it("is not saved over a value that came from the environment", async () => {
    const writer = { set: vi.fn() };

    await checkModule(rotating(), { PONTIX_PROBE_TOKEN: "from-env" }, stored(undefined), "error", undefined, writer);

    expect(writer.set).not.toHaveBeenCalled();
  });

  it("does not fail the check when the store cannot be written", async () => {
    const writer = {
      set: vi.fn(() => {
        throw new Error("disk full");
      }),
    };

    const report = await checkModule(rotating(), {}, stored("old"), "error", undefined, writer);

    expect(writer.set).toHaveBeenCalled();
    // Only the undeclared-field refusal fails it, not the write.
    expect(report.problem).toMatch(/undeclared/);
  });
});

describe("a connector that proves its sign-in with verify", () => {
  const withVerify = (verify: () => Promise<void>, seen?: { browser?: unknown }): Adapter<AdapterSession> =>
    defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      browserOrigins: ["https://example.test"],
      tools: [],
      async createSession(context) {
        if (seen !== undefined) seen.browser = context.browser;
        return { healthcheck: async () => undefined, verify, close: async () => undefined };
      },
    });

  it("reports the code verify fails with", async () => {
    const adapter = withVerify(async () => {
      throw new PontixError("auth_required", "sign in to the site in the Pontix browser");
    });

    const report = await checkModule(adapter, {}, undefined, "error");

    expect(report).toMatchObject({ module: "probe", ok: false, code: "auth_required", stage: "login" });
  });

  it("passes when verify resolves, and gives the session a browser when one is configured", async () => {
    const seen: { browser?: unknown } = {};
    const verify = vi.fn(async () => undefined);

    // Never opened: only the host is built, so nothing launches.
    const report = await checkModule(withVerify(verify, seen), { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:1" }, undefined, "error");

    expect(report).toEqual({ module: "probe", ok: true });
    expect(verify).toHaveBeenCalledOnce();
    expect(seen.browser).toBeDefined();
  });

  it("leaves other connectors alone: no verify, no problem", async () => {
    expect(await checkModule(probe({}), {}, undefined, "error")).toEqual({ module: "probe", ok: true });
  });

  it("asks the browser host to keep the page a signed-out check ends on, only for a browserAuth connector", async () => {
    const options: unknown[] = [];
    const spy = vi.spyOn(BrowserPool.prototype, "host").mockImplementation((_id: string, _origins: readonly string[], _account?: string, opts?: unknown) => {
      options.push(opts);
      return { open: async () => { throw new Error("not opened"); } };
    });
    try {
      const env = { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:1" };
      await checkModule(withVerify(async () => undefined), env, undefined, "error");
      const withAuth = defineAdapter<AdapterSession>({
        id: "probe",
        displayName: "Probe",
        homepage: "https://example.test",
        sourceKind: "private_api",
        category: "other",
        credentials: { fields: [] },
        browserOrigins: ["https://example.test"],
        browserAuth: { origin: "https://example.test", storage: "localStorage", key: "k", hosts: ["https://example.test"] },
        tools: [],
        async createSession() {
          return { healthcheck: async () => undefined, close: async () => undefined };
        },
      });
      await checkModule(withAuth, env, undefined, "error");
    } finally {
      spy.mockRestore();
    }
    expect(options[0]).not.toHaveProperty("keepSignedOutPage");
    expect(options[1]).toMatchObject({ keepSignedOutPage: true });
  });
});
