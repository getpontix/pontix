import { get } from "node:http";
import { PassThrough, Writable } from "node:stream";
import {
  defineAdapter,
  type Adapter,
  type BrowserLoginSpec,
  type AdapterSession,
  type LoginIO,
  type OAuthSpec,
  type SecretStore,
} from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJsonLogin } from "./login-io.js";
import { startLoopbackListener } from "./login-loopback.js";
import {
  captureFieldWithBrowser,
  captureWithBrowser,
  matchesRedirect,
  parseRedirect,
  resolveCdpEndpoint,
  runLogin,
} from "./login.js";

const REDIRECT = "com.example.app://callback";

const SPEC: OAuthSpec = {
  authorizationUrl: "https://auth.example.test/auth",
  tokenUrl: "https://auth.example.test/token",
  scopes: ["openid"],
  clientId: "ios",
  refreshTokenField: "refreshToken",
  redirectUri: REDIRECT,
};

function adapterWith(oauth: OAuthSpec | undefined): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [] },
    ...(oauth === undefined ? {} : { oauth }),
    tools: [],
    async createSession() {
      return { async close() {} } as unknown as AdapterSession;
    },
  });
}

function fakeStore(initial: Record<string, string> = {}): SecretStore & { written: Map<string, string> } {
  const written = new Map<string, string>();
  return {
    written,
    get: (module: string, field: string) => initial[`${module}.${field}`],
    set: (module: string, field: string, value: string) => void written.set(`${module}.${field}`, value),
  } as unknown as SecretStore & { written: Map<string, string> };
}

function harness() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) } };
}

// A developer's own sidecar settings must not turn these into remote-browser tests.
beforeEach(() => {
  vi.stubEnv("PONTIX_LOGIN_CDP_URL", "");
  vi.stubEnv("PONTIX_LOGIN_VIEW_URL", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("pontix login", () => {
  it("wants exactly one module", async () => {
    for (const named of [[], ["a", "b"]]) {
      const h = harness();
      expect(await runLogin(named, [], { io: h.io })).toBe(1);
      expect(h.err.join("\n")).toContain("exactly one module");
    }
  });

  it("reports a module that cannot be loaded", async () => {
    const h = harness();
    const code = await runLogin(["nope"], [], {
      io: h.io,
      loadAdapter: async () => {
        throw new Error("Module nope is not installed.");
      },
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("not installed");
  });

  it("says so when the connector has no OAuth sign-in", async () => {
    const h = harness();
    const code = await runLogin(["probe"], [], { io: h.io, loadAdapter: async () => adapterWith(undefined) });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("no browser login of this kind");
  });

  it("names the credential field when the client id is missing", async () => {
    const h = harness();
    const { clientId: _drop, ...rest } = SPEC;
    const spec: OAuthSpec = { ...rest, clientIdField: "clientId" };
    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => adapterWith(spec),
      openStore: () => fakeStore(),
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain('"clientId"');
  });

  it("stores the refresh token the login returns, and never prints it", async () => {
    const h = harness();
    const store = fakeStore();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ refresh_token: "secret-refresh" }), { status: 200 })),
    );

    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => adapterWith(SPEC),
      openStore: () => store,
      capture: async () => async (url) => ({ code: "c", state: new URL(url).searchParams.get("state") as string }),
    });

    expect(code).toBe(0);
    expect(store.written.get("probe.refreshToken")).toBe("secret-refresh");
    expect([...h.out, ...h.err].join("\n")).not.toContain("secret-refresh");
  });

  it("uses a literal client id as declared, without consulting the store for one", async () => {
    const h = harness();
    const store = fakeStore();
    const lookups: string[] = [];
    const get = store.get.bind(store);
    store.get = (module: string, field: string) => {
      lookups.push(`${module}.${field}`);
      return get(module, field);
    };
    const exchanged: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        exchanged.push(String(init.body));
        return new Response(JSON.stringify({ refresh_token: "secret-refresh" }), { status: 200 });
      }),
    );
    let authorizeUrl = "";

    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => adapterWith(SPEC),
      openStore: () => store,
      capture: async () => async (url) => {
        authorizeUrl = url;
        return { code: "c", state: new URL(url).searchParams.get("state") as string };
      },
    });

    expect(SPEC.clientIdField).toBeUndefined();
    expect(code).toBe(0);
    expect(new URL(authorizeUrl).searchParams.get("client_id")).toBe("ios");
    expect(new URLSearchParams(exchanged[0]).get("client_id")).toBe("ios");
    expect(lookups).toEqual([]);
  });

  it("stores nothing when the state does not match", async () => {
    const h = harness();
    const store = fakeStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => adapterWith(SPEC),
      openStore: () => store,
      capture: async () => async () => ({ code: "c", state: "forged" }),
    });
    expect(code).toBe(1);
    expect(store.written.size).toBe(0);
  });
});

describe("parseRedirect", () => {
  it("reads code and state off a custom-scheme URL", () => {
    expect(parseRedirect(`${REDIRECT}?code=abc&state=xyz`)).toEqual({ kind: "code", code: "abc", state: "xyz" });
  });
  it("reads an OAuth error, so a denial ends the wait instead of hanging", () => {
    expect(parseRedirect(`${REDIRECT}?error=access_denied&state=xyz`)).toEqual({ kind: "error", error: "access_denied" });
  });
  it("returns nothing without a code, a state, or an error", () => {
    expect(parseRedirect(`${REDIRECT}?code=abc`)).toBeUndefined();
    expect(parseRedirect("not a url")).toBeUndefined();
  });
});

describe("matchesRedirect", () => {
  it("accepts the declared URI at a boundary", () => {
    expect(matchesRedirect(`${REDIRECT}?code=a&state=b`, REDIRECT)).toBe(true);
    expect(matchesRedirect(REDIRECT, REDIRECT)).toBe(true);
  });
  it("rejects a different endpoint that merely shares the prefix", () => {
    expect(matchesRedirect(`${REDIRECT}.evil?code=a&state=b`, REDIRECT)).toBe(false);
  });
});

describe("captureWithBrowser", () => {
  type Handler = (arg?: unknown) => void;

  class FakePage {
    readonly handlers: Record<string, Handler[]> = {};
    constructor(private readonly onGoto: (page: FakePage) => void) {}
    on(event: string, handler: Handler): void {
      (this.handlers[event] ??= []).push(handler);
    }
    emit(event: string, arg?: unknown): void {
      for (const handler of this.handlers[event] ?? []) handler(arg);
    }
    async goto(): Promise<unknown> {
      this.onGoto(this);
      return undefined;
    }
  }

  const pwFor = (page: FakePage): Parameters<typeof captureWithBrowser>[0] =>
    ({
      chromium: {
        launch: async () => ({ newPage: async () => page, close: async () => undefined }),
      },
    }) as unknown as Parameters<typeof captureWithBrowser>[0];

  const run = (onGoto: (page: FakePage) => void) =>
    captureWithBrowser(pwFor(new FakePage(onGoto)), "https://accounts.example/auth", REDIRECT);

  it("settles on a 302 Location carrying code and state", async () => {
    await expect(
      run((p) => p.emit("response", { headers: () => ({ location: `${REDIRECT}?code=C&state=S` }) })),
    ).resolves.toEqual({ code: "C", state: "S" });
  });

  it("settles on a failed request to the custom scheme", async () => {
    await expect(run((p) => p.emit("requestfailed", { url: () => `${REDIRECT}?code=C2&state=S2` }))).resolves.toEqual({
      code: "C2",
      state: "S2",
    });
  });

  it("rejects when the provider redirects with an error instead of a code", async () => {
    await expect(
      run((p) => p.emit("response", { headers: () => ({ location: `${REDIRECT}?error=access_denied&state=S` }) })),
    ).rejects.toThrow(/access_denied/);
  });

  it("rejects when the window is closed before the sign-in finishes", async () => {
    await expect(run((p) => p.emit("close"))).rejects.toThrow(/closed/);
  });
});

describe("pontix login --account", () => {
  it("stores the refresh token under the account and says so", async () => {
    const h = harness();
    const writes: Array<[string, string, string, string | undefined]> = [];
    const store = {
      get: (_m: string, _f: string, account?: string) => (account === "work" ? "secret" : undefined),
      set: (m: string, f: string, v: string, account?: string) => void writes.push([m, f, v, account]),
    } as unknown as SecretStore;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ refresh_token: "rt" }), { status: 200 })),
    );

    const code = await runLogin(["probe"], [], {
      io: h.io,
      account: "work",
      loadAdapter: async () => adapterWith({ ...SPEC, clientSecretField: "clientSecret" }),
      openStore: () => store,
      capture: async () => async (url) => ({ code: "c", state: new URL(url).searchParams.get("state") as string }),
    });

    expect(h.err).toEqual([]);
    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "refreshToken", "rt", "work"]]);
    expect(h.out.join("\n")).toContain("for probe (account work)");
  });
});

describe("pontix login: interactive connectors", () => {
  type Login = NonNullable<Adapter<AdapterSession>["interactiveLogin"]>;

  const FIELDS = [
    { name: "apiId", env: "PONTIX_PROBE_API_ID", description: "id", secret: false, required: true },
    { name: "apiHash", env: "PONTIX_PROBE_API_HASH", description: "hash", secret: true, required: true },
    { name: "session", env: "PONTIX_PROBE_SESSION", description: "session", secret: true, required: true },
  ];

  function interactive(login: Login, extra: Partial<Adapter<AdapterSession>> = {}): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "messaging",
      credentials: { fields: FIELDS },
      interactiveLogin: login,
      tools: [],
      async createSession() {
        return { async close() {} } as unknown as AdapterSession;
      },
      ...extra,
    });
  }

  function terminal() {
    const controller = new AbortController();
    let closed = false;
    return {
      get closed() {
        return closed;
      },
      controller,
      make: (options?: { locale: string }) => ({
        io: {
          say: () => undefined,
          ask: async () => "",
          confirm: async () => true,
          showQr: () => undefined,
          signal: controller.signal,
          locale: options?.locale ?? "en",
        },
        abort: () => controller.abort(),
        close: () => {
          closed = true;
        },
      }),
    };
  }

  function recordingStore(initial: Record<string, string> = {}) {
    const writes: [string, string, string, string | undefined][] = [];
    const store = {
      get: (module: string, field: string) => initial[`${module}.${field}`],
      set: (module: string, field: string, value: string, account?: string) =>
        void writes.push([module, field, value, account]),
    } as unknown as SecretStore;
    return { store, writes };
  }

  it("stores every declared field the login returns, and prints only their names", async () => {
    const h = harness();
    const t = terminal();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: t.make,
      loadAdapter: async () => interactive(async () => ({ apiId: "123", session: "super-secret-session" })),
      openStore: () => store,
    });

    expect(code).toBe(0);
    expect(writes).toEqual([
      ["probe", "apiId", "123", undefined],
      ["probe", "session", "super-secret-session", undefined],
    ]);
    expect(h.out.join("\n")).toContain("Stored apiId, session for probe.");
    expect([...h.out, ...h.err].join("\n")).not.toContain("super-secret-session");
    expect(t.closed).toBe(true);
  });

  it("stores into the account's slot", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      account: "work",
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ session: "s" })),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "session", "s", "work"]]);
    expect(h.out.join("\n")).toContain("for probe (account work)");
  });

  it("hands the login what already resolves, from the store and then the environment", async () => {
    const h = harness();
    const seen: unknown[] = [];
    const { store } = recordingStore({ "probe.apiId": "stored-id" });
    await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_PROBE_API_ID: "env-id", PONTIX_PROBE_API_HASH: "env-hash" },
      terminal: terminal().make,
      loadAdapter: async () =>
        interactive(async (_io, current) => {
          seen.push({ ...current });
          return { session: "s" };
        }),
      openStore: () => store,
    });
    expect(seen).toEqual([{ apiId: "stored-id", apiHash: "env-hash", session: undefined }]);
  });

  it("refuses a field that is not declared, and stores nothing", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1", password: "x" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain('"password" is not a credential probe declared');
    expect(writes).toEqual([]);
  });

  it("refuses an empty value, and stores nothing", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1", session: "" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("cannot be saved empty");
    expect(writes).toEqual([]);
  });

  it("refuses a login that returns nothing", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({})),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("returned no credentials");
    expect(writes).toEqual([]);
  });

  it("leaves a field the environment supplies with the same value where it is, and stores the rest", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_PROBE_API_ID: "1", PONTIX_PROBE_API_HASH: "h" },
      terminal: terminal().make,
      loadAdapter: async () =>
        interactive(async (_io, current) => ({ apiId: current["apiId"]!, apiHash: current["apiHash"]!, session: "s" })),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "session", "s", undefined]]);
    expect(h.out.join("\n")).toContain("Left apiId, apiHash in the environment");
  });

  it("says nothing new was stored when the environment supplies every field", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_PROBE_API_ID: "1" },
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1" })),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(writes).toEqual([]);
    expect(h.out.join("\n")).toContain("Stored nothing new for probe. Left apiId in the environment.");
  });

  it("refuses a field the environment sets to another value, and stores none of the others", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_PROBE_API_HASH: "from-env" },
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1", apiHash: "new" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("PONTIX_PROBE_API_HASH");
    expect(writes).toEqual([]);
  });

  it("reads the account's own variable when signing in another account", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      account: "work",
      env: { PONTIX_PROBE_API_HASH__WORK: "from-env" },
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiHash: "new" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("PONTIX_PROBE_API_HASH__WORK");
    expect(writes).toEqual([]);
  });

  it("refuses to run when no one is at a terminal, without asking anything", async () => {
    const h = harness();
    let ran = false;
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: false,
      terminal: terminal().make,
      loadAdapter: async () =>
        interactive(async () => {
          ran = true;
          return { apiId: "1" };
        }),
      openStore: () => recordingStore().store,
    });
    expect(code).toBe(1);
    expect(ran).toBe(false);
    expect(h.err.join("\n")).toContain("interactive: run it in a terminal");
  });

  it("needs a credential store before asking anything", async () => {
    const h = harness();
    let ran = false;
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      terminal: terminal().make,
      loadAdapter: async () =>
        interactive(async () => {
          ran = true;
          return { apiId: "1" };
        }),
      openStore: () => undefined,
    });
    expect(code).toBe(1);
    expect(ran).toBe(false);
    expect(h.err.join("\n")).toContain("No credential store");
  });

  it("exits non-zero and stores nothing when the signal aborts", async () => {
    const h = harness();
    const t = terminal();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: t.make,
      loadAdapter: async () =>
        interactive(async (io) => {
          t.controller.abort();
          expect(io.signal.aborted).toBe(true);
          throw new Error("Login aborted.");
        }),
      openStore: () => store,
    });
    expect(code).toBe(130);
    expect(h.err.join("\n")).toContain("Nothing was stored");
    expect(writes).toEqual([]);
    expect(t.closed).toBe(true);
  });

  it("reports a login that throws, and stores nothing", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () =>
        interactive(async () => {
          throw new Error("Notice not accepted.");
        }),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("Notice not accepted.");
    expect(writes).toEqual([]);
  });

  it("prefers the interactive login over a browser one when a connector has both", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1" }), { oauth: SPEC }),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "apiId", "1", undefined]]);
  });

  it.each([["a string", "text"], ["an array", ["apiId"]], ["null", null]])(
    "refuses a login that returns %s, and stores nothing",
    async (_label, bad) => {
      const h = harness();
      const { store, writes } = recordingStore();
      const code = await runLogin(["probe"], [], {
        io: h.io,
        isTty: true,
        env: {},
        terminal: terminal().make,
        loadAdapter: async () => interactive((async () => bad) as unknown as Login),
        openStore: () => store,
      });
      expect(code).toBe(1);
      expect(h.err.join("\n")).toContain("other than a set of credential fields");
      expect(writes).toEqual([]);
    },
  );

  it("reports a store that cannot be read, instead of crashing", async () => {
    const h = harness();
    const store = {
      get: () => {
        throw new Error("store locked");
      },
      set: () => undefined,
    } as unknown as SecretStore;
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("store locked");
  });

  it("puts back what it already wrote when a later write fails", async () => {
    const h = harness();
    const data = new Map<string, string>([["probe.apiId", "old-id"]]);
    let sets = 0;
    const store = {
      get: (module: string, field: string) => data.get(`${module}.${field}`),
      set: (module: string, field: string, value: string) => {
        sets += 1;
        if (sets === 2) throw new Error("disk full");
        data.set(`${module}.${field}`, value);
      },
      forget: (module: string, field: string) => void data.delete(`${module}.${field}`),
    } as unknown as SecretStore;
    // apiId had a value (restored), apiHash did not (forgotten); session fails.
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "new-id", session: "s" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("disk full");
    expect(h.err.join("\n")).toContain("Nothing was changed");
    expect(Object.fromEntries(data)).toEqual({ "probe.apiId": "old-id" });
  });

  it("forgets a field that did not exist before when a later write fails", async () => {
    const h = harness();
    const data = new Map<string, string>();
    let sets = 0;
    const store = {
      get: (module: string, field: string) => data.get(`${module}.${field}`),
      set: (module: string, field: string, value: string) => {
        sets += 1;
        if (sets === 2) throw new Error("disk full");
        data.set(`${module}.${field}`, value);
      },
      forget: (module: string, field: string) => void data.delete(`${module}.${field}`),
    } as unknown as SecretStore;
    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      loadAdapter: async () => interactive(async () => ({ apiId: "1", session: "s" })),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(data.size).toBe(0);
  });
});

describe("runLogin --io=json", () => {
  const FIELDS = [
    { name: "apiId", env: "PONTIX_PROBE_API_ID", description: "id", secret: false, required: true },
    { name: "session", env: "PONTIX_PROBE_SESSION", description: "session", secret: true, required: true },
  ];

  function adapter(
    login?: (io: LoginIO) => Promise<Record<string, string>>,
  ): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "messaging",
      credentials: { fields: FIELDS },
      ...(login === undefined ? {} : { interactiveLogin: (io: LoginIO) => login(io) }),
      tools: [],
      async createSession() {
        return { async close() {} } as unknown as AdapterSession;
      },
    });
  }

  function wire() {
    const input = new PassThrough();
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });
    const errors: string[] = [];
    const writes: [string, string, string][] = [];
    const store = { get: () => undefined, set: (m: string, f: string, v: string) => void writes.push([m, f, v]) } as unknown as SecretStore;
    const events = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    return { input, lines, errors, writes, store, events, output };
  }

  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it("refuses an OAuth-only connector instead of starting a loopback listener", async () => {
    const w = wire();
    const { redirectUri: _drop, ...loopbackSpec } = SPEC;
    const opened: string[] = [];
    const code = await runLogin(["probe"], ["--io=json", "--port", "48123"], {
      io: { out: (l) => w.errors.push(l), err: (l) => w.errors.push(l) },
      isTty: false,
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () => adapterWith(loopbackSpec),
      openStore: () => w.store,
      openUrl: (url) => void opened.push(url),
    });

    expect(code).toBe(1);
    expect(opened).toEqual([]);
    expect(w.writes).toEqual([]);
    const done = w.events().find((event) => event["type"] === "done");
    expect(done?.["ok"]).toBe(false);
    expect(String(done?.["message"])).toContain("--io=json has nothing to drive");
  });

  it("runs the login over JSON lines without a terminal and stores what it returns", async () => {
    const w = wire();
    const done = runLogin(["probe"], ["--io=json"], {
      io: { out: (l) => w.errors.push(l), err: (l) => w.errors.push(l) },
      isTty: false,
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () =>
        adapter(async (io) => {
          io.say("notice");
          const hash = await io.ask("Hash?", { secret: true });
          return { apiId: "1", session: `s-${hash.length}` };
        }),
      openStore: () => w.store,
    });
    await tick();
    w.input.write('{"id":"1","value":"abcd"}\n');

    expect(await done).toBe(0);
    expect(w.writes).toEqual([
      ["probe", "apiId", "1"],
      ["probe", "session", "s-4"],
    ]);
    expect(w.events()).toEqual([
      { type: "say", text: "notice" },
      { type: "ask", id: "1", prompt: "Hash?", secret: true },
      { type: "done", ok: true, message: "Signed in. Stored apiId, session for probe." },
    ]);
    // stdout holds events only, and never the answer.
    expect(w.lines.join("\n")).not.toContain("abcd");
  });

  it("aborts when the input ends, stores nothing and exits non-zero", async () => {
    const w = wire();
    const done = runLogin(["probe"], ["--io=json"], {
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () => adapter(async (io) => ({ apiId: await io.ask("Id?"), session: "x" })),
      openStore: () => w.store,
    });
    await tick();
    w.input.end();

    expect(await done).toBe(130);
    expect(w.writes).toEqual([]);
    expect(w.events().at(-1)).toEqual({ type: "done", ok: false, message: "Login aborted. Nothing was stored." });
  });

  it("reports a connector with no interactive login as a done event", async () => {
    const w = wire();
    const code = await runLogin(["probe"], ["--io=json"], {
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () => adapter(),
      openStore: () => w.store,
    });

    expect(code).toBe(1);
    expect(w.events()).toEqual([
      { type: "done", ok: false, message: "probe has no interactive login, so --io=json has nothing to drive." },
    ]);
  });

  it("reports a failure before the login starts as the one done event, from the outcome", async () => {
    const w = wire();
    const code = await runLogin(["probe"], ["--io=json"], {
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () => adapter(async () => ({ apiId: "1", session: "s" })),
      openStore: () => {
        throw new Error("The key is wrong.");
      },
    });

    expect(code).toBe(1);
    expect(w.events()).toEqual([{ type: "done", ok: false, message: "The key is wrong." }]);
  });

  it("on SIGTERM aborts, and forces the exit when the adapter ignores the signal", async () => {
    const w = wire();
    const exit = vi.fn();
    const stuck = new Promise<never>(() => undefined);
    // An adapter that never looks at io.signal.
    void runLogin(["probe"], ["--io=json"], {
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      loadAdapter: async () => adapter(async () => stuck),
      openStore: () => w.store,
      env: {},
      exit,
      sigtermGraceMs: 10,
    });
    await tick();
    process.emit("SIGTERM");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));

    expect(w.events()).toEqual([{ type: "done", ok: false, message: "Login aborted. Nothing was stored." }]);
    expect(w.writes).toEqual([]);
    w.input.end();
  });

  it("rejects any other --io value before loading anything", async () => {
    const err: string[] = [];
    const loadAdapter = vi.fn();
    for (const flags of [["--io=xml"], ["--io"], ["--io=json", "--io=json"]]) {
      expect(await runLogin(["probe"], flags, { io: { out: () => undefined, err: (l) => err.push(l) }, loadAdapter })).toBe(1);
    }
    expect(err).toHaveLength(3);
    expect(loadAdapter).not.toHaveBeenCalled();
  });

  describe("the language", () => {
    /** Runs the probe login with these flags and reports the locale its io saw. */
    async function localeSeen(flags: string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number; seen?: string; factory?: string }> {
      const w = wire();
      let seen: string | undefined;
      let factory: string | undefined;
      const code = await runLogin(["probe"], ["--io=json", ...flags], {
        io: { out: () => undefined, err: (l) => w.errors.push(l) },
        isTty: false,
        env,
        jsonLogin: (options) => {
          factory = options.locale;
          return createJsonLogin({ input: w.input, output: w.output, locale: options.locale });
        },
        loadAdapter: async () =>
          adapter(async (io) => {
            seen = io.locale;
            return { apiId: "1", session: "s" };
          }),
        openStore: () => w.store,
      });
      return { code, ...(seen === undefined ? {} : { seen }), ...(factory === undefined ? {} : { factory }) };
    }

    it("hands --lang to the login as io.locale", async () => {
      expect(await localeSeen(["--lang", "es"])).toEqual({ code: 0, seen: "es", factory: "es" });
      expect((await localeSeen(["--lang", "PT_br"])).seen).toBe("pt-br");
    });

    it("takes --lang=es as well as --lang es", async () => {
      expect((await localeSeen(["--lang=es"])).seen).toBe("es");
      expect((await localeSeen(["--lang=PT_br"])).seen).toBe("pt-br");
    });

    it("refuses a bad --lang=… too", async () => {
      const w = wire();
      const code = await runLogin(["probe"], ["--io=json", "--lang="], {
        io: { out: () => undefined, err: (l) => w.errors.push(l) },
        env: {},
        loadAdapter: vi.fn(),
      });
      expect([code, w.errors[0]]).toEqual([1, expect.stringMatching(/--lang expects/)]);
    });

    it("is English when nothing says otherwise, and follows the terminal's locale variables", async () => {
      expect((await localeSeen([])).seen).toBe("en");
      expect((await localeSeen([], { LANG: "es_ES.UTF-8" })).seen).toBe("es");
      expect((await localeSeen([], { LC_ALL: "C", LANG: "es_ES.UTF-8" })).seen).toBe("en");
      // The flag beats the environment.
      expect((await localeSeen(["--lang", "en"], { LANG: "es_ES.UTF-8" })).seen).toBe("en");
    });

    it("refuses a language that is not a code, before running anything", async () => {
      const w = wire();
      const loadAdapter = vi.fn();
      for (const bad of ["../etc", "", "español"]) {
        const code = await runLogin(["probe"], ["--io=json", "--lang", bad], {
          io: { out: () => undefined, err: (l) => w.errors.push(l) },
          env: {},
          loadAdapter,
        });
        expect(code).toBe(1);
      }
      expect(w.errors[0]).toMatch(/--lang expects/);
      expect(loadAdapter).not.toHaveBeenCalled();
    });

    it("gives the terminal front end the same locale", async () => {
      const t = { locale: "" };
      const code = await runLogin(["probe"], ["--lang", "es"], {
        io: { out: () => undefined, err: () => undefined },
        isTty: true,
        env: {},
        terminal: (options) => {
          t.locale = options.locale;
          return { io: { say() {}, ask: async () => "", confirm: async () => true, showQr() {}, signal: new AbortController().signal, locale: options.locale }, abort() {}, close() {} };
        },
        loadAdapter: async () => adapter(async () => ({ apiId: "1", session: "s" })),
        openStore: () => wire().store,
      });
      expect(code).toBe(0);
      expect(t.locale).toBe("es");
    });
  });
});

describe("pontix login: a sign-in on the service's own website", () => {
  const SIGN_IN: BrowserLoginSpec = {
    startUrl: "https://shop.example.test/",
    capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
  };
  const FIELDS = [
    { name: "refreshToken", env: "PONTIX_PROBE_REFRESH_TOKEN", description: "t", secret: true, required: true, setBy: "login" as const },
  ];
  const SECRET = "refresh-value-8c1f";

  function browserAdapter(browserLogin: BrowserLoginSpec | null = SIGN_IN): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "supermarket",
      credentials: { fields: FIELDS },
      ...(browserLogin === null ? {} : { browserLogin }),
      tools: [],
      async createSession() {
        return { async close() {} } as unknown as AdapterSession;
      },
    });
  }

  function terminal(locale = "en") {
    const controller = new AbortController();
    const said: string[] = [];
    return {
      said,
      controller,
      make: () => ({
        io: {
          say: (text: string) => void said.push(text),
          ask: async () => "",
          confirm: async () => true,
          showQr: () => undefined,
          signal: controller.signal,
          locale,
        },
        abort: () => controller.abort(),
        close: () => undefined,
      }),
    };
  }

  function recordingStore() {
    const writes: [string, string, string, string | undefined][] = [];
    const store = {
      get: () => undefined,
      set: (module: string, field: string, value: string, account?: string) =>
        void writes.push([module, field, value, account]),
    } as unknown as SecretStore;
    return { store, writes };
  }

  it("stores the captured field in the declared credential, and prints only its name", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const t = terminal();
    const captureField = vi.fn(async () => SECRET);

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: t.make,
      captureField,
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(0);
    expect(captureField).toHaveBeenCalledWith(SIGN_IN, t.controller.signal);
    expect(writes).toEqual([["probe", "refreshToken", SECRET, undefined]]);
    expect(h.out.join("\n")).toContain("Stored refreshToken for probe");
    expect([...h.out, ...h.err, ...t.said].join("\n")).not.toContain(SECRET);
    expect(t.said.join("\n")).toContain("shop.example.test");
  });

  it("points at the sign-in browser instead of a local window when one is configured", async () => {
    const h = harness();
    const { store } = recordingStore();
    const t = terminal();

    await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_LOGIN_CDP_URL: "http://browser:9223", PONTIX_LOGIN_VIEW_URL: "http://localhost:3000" },
      terminal: t.make,
      captureField: async () => SECRET,
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(t.said.join("\n")).toContain("http://localhost:3000");
    expect(t.said.join("\n")).not.toContain("A browser window will open");
  });

  it("speaks Spanish to a person who reads it", async () => {
    const t = terminal("es");
    await runLogin(["probe"], [], {
      io: harness().io,
      isTty: true,
      env: {},
      terminal: t.make,
      captureField: async () => SECRET,
      loadAdapter: async () => browserAdapter(),
      openStore: () => recordingStore().store,
    });

    expect(t.said.join("\n")).toContain("Inicia sesión");
  });

  it("stores into the account's slot", async () => {
    const { store, writes } = recordingStore();
    const h = harness();

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      account: "maria",
      terminal: terminal().make,
      captureField: async () => SECRET,
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "refreshToken", SECRET, "maria"]]);
    expect(h.out.join("\n")).toContain("(account maria)");
  });

  it("refuses a declaration that names a credential the connector did not declare, before any browser opens", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const captureField = vi.fn(async () => SECRET);

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      captureField,
      loadAdapter: async () => browserAdapter({ ...SIGN_IN, capture: { ...SIGN_IN.capture, into: "session" } }),
      openStore: () => store,
    });

    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain('"session" is not a declared credential field');
    expect(captureField).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("stores nothing, and says why, when the browser step fails", async () => {
    const h = harness();
    const { store, writes } = recordingStore();

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: terminal().make,
      captureField: async () => {
        throw new Error("The browser window was closed before the sign-in finished.");
      },
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("window was closed");
    expect(writes).toEqual([]);
  });

  it("exits aborted when the person presses Ctrl-C", async () => {
    const h = harness();
    const { store, writes } = recordingStore();
    const t = terminal();

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: {},
      terminal: t.make,
      captureField: async (_spec, signal) => {
        t.controller.abort();
        expect(signal.aborted).toBe(true);
        throw new Error("Login aborted.");
      },
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(130);
    expect(writes).toEqual([]);
  });

  it("refuses a value the environment would shadow, rather than storing one that never takes effect", async () => {
    const h = harness();
    const { store, writes } = recordingStore();

    const code = await runLogin(["probe"], [], {
      io: h.io,
      isTty: true,
      env: { PONTIX_PROBE_REFRESH_TOKEN: "from-the-environment" },
      terminal: terminal().make,
      captureField: async () => SECRET,
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("PONTIX_PROBE_REFRESH_TOKEN");
    expect(writes).toEqual([]);
  });

  it("runs over JSON lines for the panel, with no terminal, and never emits the value", async () => {
    const input = new PassThrough();
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });
    const { store, writes } = recordingStore();

    const code = await runLogin(["probe"], ["--io=json"], {
      isTty: false,
      env: {},
      jsonLogin: () => createJsonLogin({ input, output }),
      captureField: async () => SECRET,
      loadAdapter: async () => browserAdapter(),
      openStore: () => store,
    });

    expect(code).toBe(0);
    expect(writes).toEqual([["probe", "refreshToken", SECRET, undefined]]);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events[0]).toMatchObject({ type: "say" });
    expect(events.at(-1)).toEqual({ type: "done", ok: true, message: "Signed in. Stored refreshToken for probe." });
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("still says a connector with neither kind of sign-in has nothing to drive", async () => {
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });

    const code = await runLogin(["probe"], ["--io=json"], {
      jsonLogin: () => createJsonLogin({ input: new PassThrough(), output }),
      loadAdapter: async () => browserAdapter(null),
      openStore: () => recordingStore().store,
    });

    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("has no interactive login");
  });
});

describe("captureFieldWithBrowser", () => {
  type Handler = (arg?: unknown) => void;

  const SPEC: BrowserLoginSpec = {
    startUrl: "https://shop.example.test/",
    capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
  };
  const TOKENS = "https://shop.example.test/api/auth/tokens/";

  class FakePage {
    readonly handlers: Record<string, Handler[]> = {};
    visited: string[] = [];
    on(event: string, handler: Handler): void {
      (this.handlers[event] ??= []).push(handler);
    }
    emit(event: string, arg?: unknown): void {
      for (const handler of this.handlers[event] ?? []) handler(arg);
    }
    async goto(url: string): Promise<unknown> {
      this.visited.push(url);
      return undefined;
    }
  }

  /** A response with no request body to read: `postData` does not exist, so reading it would throw. */
  function response(method: string, url: string, status: number, body: string) {
    return {
      request: () => ({ method: () => method, url: () => url }),
      url: () => url,
      status: () => status,
      headers: () => ({}),
      text: vi.fn(async () => body),
    };
  }

  function start(signal: AbortSignal = new AbortController().signal) {
    const page = new FakePage();
    const closed = vi.fn(async () => undefined);
    const pw = {
      chromium: { launch: async () => ({ newPage: async () => page, close: closed }) },
    } as unknown as Parameters<typeof captureFieldWithBrowser>[0];
    const result = captureFieldWithBrowser(pw, SPEC, signal);
    // Settled early on purpose when it is going to reject, so no rejection is unhandled.
    const settled = result.then(
      (value) => ({ value }),
      (error: Error) => ({ error }),
    );
    return { page, closed, settled };
  }

  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it("opens the start page, visible, and resolves with the declared field of the declared response", async () => {
    const { page, closed, settled } = start();
    await tick();

    page.emit("response", response("POST", TOKENS, 200, JSON.stringify({ refresh_token: "R1", access_token: "A1" })));

    expect(await settled).toEqual({ value: "R1" });
    expect(page.visited).toEqual(["https://shop.example.test/"]);
    expect(closed).toHaveBeenCalled();
  });

  it("keeps waiting through responses that are not the one, without reading their bodies", async () => {
    const { page, settled } = start();
    await tick();
    const ignored = [
      response("GET", TOKENS, 200, JSON.stringify({ refresh_token: "GET" })),
      response("POST", "https://shop.example.test/api/other/", 200, JSON.stringify({ refresh_token: "PATH" })),
      response("POST", "https://evil.test/api/auth/tokens/", 200, JSON.stringify({ refresh_token: "ORIGIN" })),
      // A wrong password: the person tries again.
      response("POST", TOKENS, 400, JSON.stringify({ errors: [{ code: "invalid" }] })),
      response("POST", TOKENS, 302, ""),
    ];

    for (const each of ignored) page.emit("response", each);
    await tick();
    for (const each of ignored) expect(each.text).not.toHaveBeenCalled();

    page.emit("response", response("POST", TOKENS, 200, JSON.stringify({ refresh_token: "GOOD" })));
    expect(await settled).toEqual({ value: "GOOD" });
  });

  it.each([
    ["has no such field", JSON.stringify({ access_token: "A" })],
    ["carries it empty", JSON.stringify({ refresh_token: "" })],
    ["carries it as a number", JSON.stringify({ refresh_token: 7 })],
    ["carries it nested", JSON.stringify({ data: { refresh_token: "R" } })],
    ["is not an object", JSON.stringify(["refresh_token"])],
    ["is not JSON", "<html>no</html>"],
  ])("fails clearly when the matching response %s, naming nothing from the body", async (_label, body) => {
    const { page, closed, settled } = start();
    await tick();

    page.emit("response", response("POST", TOKENS, 200, body));

    const outcome = (await settled) as { error?: Error };
    expect(outcome.error?.message).toContain('had no "refresh_token" field');
    expect(outcome.error?.message).not.toContain("A");
    expect(closed).toHaveBeenCalled();
  });

  it("keeps waiting when a matching response's body cannot be read", async () => {
    const { page, settled } = start();
    await tick();
    const broken = response("POST", TOKENS, 200, "");
    broken.text.mockRejectedValueOnce(new Error("body unavailable"));

    page.emit("response", broken);
    await tick();
    page.emit("response", response("POST", TOKENS, 200, JSON.stringify({ refresh_token: "AFTER" })));

    expect(await settled).toEqual({ value: "AFTER" });
  });

  it("rejects when the window is closed before the sign-in finishes", async () => {
    const { page, settled } = start();
    await tick();

    page.emit("close");

    expect(((await settled) as { error: Error }).error.message).toMatch(/closed/);
  });

  it("rejects, and closes the browser, when the login is aborted", async () => {
    const controller = new AbortController();
    const { closed, settled } = start(controller.signal);
    await tick();

    controller.abort();

    expect(((await settled) as { error: Error }).error.message).toMatch(/aborted/);
    expect(closed).toHaveBeenCalled();
  });

  it("never opens a browser for a login that was already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const launch = vi.fn();

    await expect(
      captureFieldWithBrowser({ chromium: { launch } } as unknown as Parameters<typeof captureFieldWithBrowser>[0], SPEC, controller.signal),
    ).rejects.toThrow(/aborted/);
    expect(launch).not.toHaveBeenCalled();
  });

  it("ignores a second matching response once one has settled it", async () => {
    const { page, settled } = start();
    await tick();

    page.emit("response", response("POST", TOKENS, 200, JSON.stringify({ refresh_token: "FIRST" })));
    page.emit("response", response("POST", TOKENS, 200, JSON.stringify({ refresh_token: "SECOND" })));

    expect(await settled).toEqual({ value: "FIRST" });
  });
});

describe("sign-in through a remote browser (PONTIX_LOGIN_CDP_URL)", () => {
  type Handler = (arg?: unknown) => void;

  class FakePage {
    readonly handlers: Record<string, Handler[]> = {};
    on(event: string, handler: Handler): void {
      (this.handlers[event] ??= []).push(handler);
    }
    emit(event: string, arg?: unknown): void {
      for (const handler of this.handlers[event] ?? []) handler(arg);
    }
    async goto(): Promise<unknown> {
      this.emit("response", { headers: () => ({ location: `${REDIRECT}?code=C&state=S` }) });
      return undefined;
    }
  }

  function fakePlaywright(options: { connect?: () => Promise<unknown> } = {}) {
    const calls: string[] = [];
    const page = new FakePage();
    const context = {
      newPage: async () => page,
      close: vi.fn(async () => void calls.push("context.close")),
    };
    const ownTab = { goto: vi.fn(async (_url: string) => void calls.push("ownTab.goto")) };
    const browser = {
      newContext: vi.fn(async () => context),
      contexts: () => [{ pages: () => [ownTab] }],
      newPage: vi.fn(),
      close: vi.fn(async () => void calls.push("browser.close")),
    };
    const launch = vi.fn();
    const connectOverCDP = vi.fn(options.connect ?? (async () => browser));
    const pw = { chromium: { launch, connectOverCDP } } as unknown as Parameters<typeof captureWithBrowser>[0];
    return { pw, launch, connectOverCDP, browser, context, ownTab, calls };
  }

  it("connects instead of launching, signs in on a fresh context and puts away only what it opened", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://127.0.0.1:9223");
    const { pw, launch, connectOverCDP, browser, context, ownTab, calls } = fakePlaywright();

    await expect(captureWithBrowser(pw, "https://accounts.example/auth", REDIRECT)).resolves.toEqual({
      code: "C",
      state: "S",
    });

    expect(connectOverCDP).toHaveBeenCalledWith("http://127.0.0.1:9223");
    expect(launch).not.toHaveBeenCalled();
    // A new context, never the remote browser's own default one with its tabs.
    expect(browser.newContext).toHaveBeenCalledOnce();
    // The page follows the window instead of Playwright's fixed 1280x720.
    expect(browser.newContext).toHaveBeenCalledWith({ viewport: null });
    expect(browser.newPage).not.toHaveBeenCalled();
    // The context goes first, so the sign-in's cookies are discarded; the browser
    // call only ends our connection to a process that is not ours.
    // The browser's own tab is told the sign-in is over instead of staying blank.
    expect(calls).toEqual(["context.close", "ownTab.goto", "browser.close"]);
    expect(context.close).toHaveBeenCalledOnce();
    expect(String(ownTab.goto.mock.calls[0]?.[0])).toMatch(/^data:text\/html/);
  });

  it("works the same for a browserLogin connector", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://127.0.0.1:9223");
    const spec: BrowserLoginSpec = {
      startUrl: "https://shop.example.test/",
      capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
    };
    const { pw, launch, connectOverCDP, calls } = fakePlaywright();
    const page = new FakePage();
    page.goto = async () => {
      page.emit("response", {
        request: () => ({ method: () => "POST", url: () => "https://shop.example.test/api/auth/tokens/" }),
        url: () => "https://shop.example.test/api/auth/tokens/",
        status: () => 200,
        headers: () => ({}),
        text: async () => JSON.stringify({ refresh_token: "R1" }),
      });
      return undefined;
    };
    const remote = pw as unknown as { chromium: { connectOverCDP: ReturnType<typeof vi.fn> } };
    remote.chromium.connectOverCDP.mockResolvedValueOnce({
      newContext: async () => ({
        newPage: async () => page,
        close: async () => void calls.push("context.close"),
      }),
      close: async () => void calls.push("browser.close"),
    });

    await expect(captureFieldWithBrowser(pw, spec, new AbortController().signal)).resolves.toBe("R1");
    expect(connectOverCDP).toHaveBeenCalledOnce();
    expect(launch).not.toHaveBeenCalled();
    expect(calls).toEqual(["context.close", "browser.close"]);
  });

  it("launches a local browser when the variable is unset", async () => {
    const launch = vi.fn(async () => ({
      newPage: async () => {
        const page = new FakePage();
        return page;
      },
      close: async () => undefined,
    }));
    const connectOverCDP = vi.fn();
    const pw = { chromium: { launch, connectOverCDP } } as unknown as Parameters<typeof captureWithBrowser>[0];

    await captureWithBrowser(pw, "https://accounts.example/auth", REDIRECT);

    expect(launch).toHaveBeenCalledOnce();
    expect(connectOverCDP).not.toHaveBeenCalled();
  });

  it("says the sign-in browser cannot be reached, naming where but not the path", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://user:pw@127.0.0.1:9223/secret-path");
    const { pw, launch } = fakePlaywright({
      connect: async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:9223\n  extra detail");
      },
    });

    const failure = captureWithBrowser(pw, "https://accounts.example/auth", REDIRECT);
    await expect(failure).rejects.toThrow(/Could not reach the sign-in browser at http:\/\/127\.0\.0\.1:9223/);
    await expect(failure).rejects.toThrow(/ECONNREFUSED/);
    await expect(failure).rejects.not.toThrow(/secret-path|extra detail|pw@/);
    expect(launch).not.toHaveBeenCalled();
  });

  it("refuses a value that is not a URL", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "not a url");
    const { pw, connectOverCDP } = fakePlaywright();

    await expect(captureWithBrowser(pw, "https://accounts.example/auth", REDIRECT)).rejects.toThrow(
      /PONTIX_LOGIN_CDP_URL is not a valid URL/,
    );
    expect(connectOverCDP).not.toHaveBeenCalled();
  });

  it("disconnects when the context cannot be created", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://127.0.0.1:9223");
    const { pw, browser } = fakePlaywright();
    browser.newContext.mockRejectedValueOnce(new Error("no context"));

    await expect(captureWithBrowser(pw, "https://accounts.example/auth", REDIRECT)).rejects.toThrow("no context");
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it("tells the person where the browser is, in their language", async () => {
    vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://browser:9223");
    vi.stubEnv("PONTIX_LOGIN_VIEW_URL", "http://localhost:3000");
    for (const [lang, expected] of [
      ["en", /open it at http:\/\/localhost:3000/],
      ["es", /ábrelo en http:\/\/localhost:3000/],
    ] as const) {
      const h = harness();
      await runLogin(["probe"], ["--lang", lang], {
        io: h.io,
        loadAdapter: async () => adapterWith(SPEC),
        openStore: () => fakeStore({ "probe.clientId": "id" }),
        capture: async () => {
          throw new Error("stop here");
        },
      });
      expect(h.out.join("\n")).toMatch(expected);
    }
  });
});

describe("resolveCdpEndpoint", () => {
  const resolver = (address: string, family = 4) => vi.fn(async () => ({ address, family }));

  it("leaves an IP address or localhost alone, with no lookup", async () => {
    const resolve = resolver("10.0.0.9");
    for (const url of ["http://127.0.0.1:9223", "http://localhost:9222", "http://[::1]:9222", "ws://10.1.2.3:9223/devtools/browser/x"]) {
      await expect(resolveCdpEndpoint(url, resolve)).resolves.toBe(url);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("swaps a service name for its address because Chromium refuses a DevTools Host that is not an IP", async () => {
    const resolve = resolver("172.18.0.3");
    await expect(resolveCdpEndpoint("http://browser:9223", resolve)).resolves.toBe("http://172.18.0.3:9223");
    await expect(resolveCdpEndpoint("ws://browser:9223/devtools/browser/abc", resolve)).resolves.toBe(
      "ws://172.18.0.3:9223/devtools/browser/abc",
    );
    expect(resolve).toHaveBeenCalledWith("browser");
  });

  it("brackets an IPv6 answer", async () => {
    await expect(resolveCdpEndpoint("http://browser:9223", resolver("fd00::2", 6))).resolves.toBe("http://[fd00::2]:9223");
  });

  it("refuses what is not a browser address", async () => {
    await expect(resolveCdpEndpoint("browser:9223")).rejects.toThrow(/must start with|not a valid URL/);
    await expect(resolveCdpEndpoint("file:///etc/passwd")).rejects.toThrow(/must start with/);
  });
});

describe("pontix login: loopback sign-in (no redirect declared)", () => {
  const { redirectUri: _drop, ...rest } = SPEC;
  const OPEN: OAuthSpec = { ...rest, clientIdField: "clientId", clientSecretField: "clientSecret" };
  const { clientId: _id, ...OPEN_FIELDS } = OPEN;
  const SPEC_OPEN: OAuthSpec = OPEN_FIELDS;

  /** One GET to a loopback address, the way a browser's redirect arrives. Resolves with the status. */
  function hit(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      get(url, { headers, agent: false }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      }).on("error", reject);
    });
  }

  /** Plays the browser: when told to open the authorization URL, redirects to the callback with `answer`. */
  function browser(answer: (state: string) => string) {
    const opened: string[] = [];
    const redirects: Array<{ status: number; body: string }> = [];
    const openUrl = (url: string): void => {
      opened.push(url);
      const params = new URL(url).searchParams;
      const target = `${params.get("redirect_uri")}?${answer(params.get("state") as string)}`;
      void hit(target).then((result) => redirects.push(result));
    };
    return { opened, redirects, openUrl };
  }

  function wire(token = "secret-refresh") {
    const exchanged: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        exchanged.push(String(init.body));
        return new Response(JSON.stringify({ refresh_token: token }), { status: 200 });
      }),
    );
    return exchanged;
  }

  const store = () => fakeStore({ "probe.clientId": "client-1", "probe.clientSecret": "shh" });
  const loadAdapter = async () => adapterWith(SPEC_OPEN);

  it("prints the URL, stores the refresh token and never prints it", async () => {
    const h = harness();
    const secrets = store();
    const exchanged = wire();
    const b = browser((state) => `code=the-code&state=${state}`);

    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter,
      openStore: () => secrets,
      openUrl: b.openUrl,
    });

    expect(code).toBe(0);
    expect(secrets.written.get("probe.refreshToken")).toBe("secret-refresh");
    expect(h.out).toContain(b.opened[0]);
    expect(h.out.join("\n")).toContain("Signed in. Stored refreshToken for probe.");
    expect([...h.out, ...h.err].join("\n")).not.toContain("secret-refresh");

    const params = new URL(b.opened[0] as string).searchParams;
    expect(params.get("client_id")).toBe("client-1");
    expect(params.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+\/oauth\/callback$/);
    const body = new URLSearchParams(exchanged[0]);
    expect(body.get("code")).toBe("the-code");
    expect(body.get("client_secret")).toBe("shh");
    expect(body.get("redirect_uri")).toBe(params.get("redirect_uri"));
    await vi.waitFor(() => expect(b.redirects[0]?.status).toBe(200));
  });

  it("takes the client id and secret from their variables when the store has none", async () => {
    const h = harness();
    const exchanged = wire();
    const secrets = fakeStore();
    const b = browser((state) => `code=c&state=${state}`);
    const field = (name: string, env: string, secret: boolean) => ({ name, env, description: name, secret, required: true });
    const withFields = defineAdapter<AdapterSession>({
      ...adapterWith(SPEC_OPEN),
      credentials: {
        fields: [
          field("clientId", "PONTIX_PROBE_CLIENT_ID", false),
          field("clientSecret", "PONTIX_PROBE_CLIENT_SECRET", true),
          field("refreshToken", "PONTIX_PROBE_REFRESH_TOKEN", true),
        ],
      },
    });

    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => withFields,
      openStore: () => secrets,
      openUrl: b.openUrl,
      env: { PONTIX_PROBE_CLIENT_ID: "from-env", PONTIX_PROBE_CLIENT_SECRET: "env-shh" },
    });

    expect(code).toBe(0);
    expect(new URL(b.opened[0] as string).searchParams.get("client_id")).toBe("from-env");
    expect(new URLSearchParams(exchanged[0]).get("client_secret")).toBe("env-shh");
    expect(secrets.written.get("probe.refreshToken")).toBe("secret-refresh");
    expect(secrets.written.has("probe.clientId")).toBe(false);
  });

  it("names the variable when there is no client id anywhere", async () => {
    const h = harness();
    const withFields = defineAdapter<AdapterSession>({
      ...adapterWith(SPEC_OPEN),
      credentials: {
        fields: [{ name: "clientId", env: "PONTIX_PROBE_CLIENT_ID", description: "id", secret: false, required: true }],
      },
    });

    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter: async () => withFields,
      openStore: () => fakeStore(),
      env: {},
    });

    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("PONTIX_PROBE_CLIENT_ID");
  });

  it("closes the listener once the sign-in is over", async () => {
    const h = harness();
    wire();
    const b = browser((state) => `code=c&state=${state}`);
    await runLogin(["probe"], [], { io: h.io, loadAdapter, openStore: store, openUrl: b.openUrl });

    const redirect = new URL(new URL(b.opened[0] as string).searchParams.get("redirect_uri") as string);
    await expect(hit(`http://127.0.0.1:${redirect.port}/oauth/callback?code=c&state=s`)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
  });

  it("stores the token under the account given", async () => {
    const h = harness();
    wire();
    const written: string[] = [];
    const secrets = store();
    secrets.set = ((module: string, field: string, _value: string, account?: string) =>
      void written.push(`${module}.${field}.${account}`)) as SecretStore["set"];
    const b = browser((state) => `code=c&state=${state}`);
    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter,
      openStore: () => secrets,
      openUrl: b.openUrl,
      account: "work",
    });
    expect(code).toBe(0);
    expect(written).toEqual(["probe.refreshToken.work"]);
    expect(h.out.join("\n")).toContain("(account work)");
  });

  it("binds the port --port names", async () => {
    const h = harness();
    wire();
    const free = await startLoopbackListener({ timeoutMs: 1000 });
    const port = Number(new URL(free.redirectUri).port);
    await free.close();
    const b = browser((state) => `code=c&state=${state}`);

    const code = await runLogin(["probe"], ["--port", String(port)], {
      io: h.io,
      loadAdapter,
      openStore: store,
      openUrl: b.openUrl,
    });
    expect(code).toBe(0);
    expect(new URL(b.opened[0] as string).searchParams.get("redirect_uri")).toBe(
      `http://127.0.0.1:${port}/oauth/callback`,
    );
  });

  it("stores nothing and exits nonzero when consent is denied", async () => {
    const h = harness();
    const secrets = store();
    const exchanged = wire();
    const b = browser((state) => `error=access_denied&state=${state}`);
    const code = await runLogin(["probe"], [], { io: h.io, loadAdapter, openStore: () => secrets, openUrl: b.openUrl });

    expect(code).toBe(1);
    expect(secrets.written.size).toBe(0);
    expect(exchanged).toEqual([]);
    expect(h.err.join("\n")).toContain("access_denied");
  });

  it("does not echo a hostile error value into the browser page or the terminal", async () => {
    const h = harness();
    wire();
    const b = browser((state) => `error=${encodeURIComponent("<script>alert(1)</script>")}&state=${state}`);
    const code = await runLogin(["probe"], [], { io: h.io, loadAdapter, openStore: store, openUrl: b.openUrl });
    await vi.waitFor(() => expect(b.redirects).toHaveLength(1));

    expect(code).toBe(1);
    expect(b.redirects[0]?.body).not.toContain("script");
    expect(h.err.join("\n")).not.toContain("script");
  });

  it("turns away a callback with another state, stores nothing and never calls the token endpoint", async () => {
    const h = harness();
    const secrets = store();
    const exchanged = wire();
    const b = browser(() => "code=c&state=forged");
    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter,
      openStore: () => secrets,
      openUrl: b.openUrl,
      loopbackTimeoutMs: 200,
    });

    expect(code).toBe(1);
    expect(secrets.written.size).toBe(0);
    expect(exchanged).toEqual([]);
    await vi.waitFor(() => expect(b.redirects[0]?.status).toBe(400));
    expect(h.err.join("\n")).toContain("No sign-in came back");
  });

  it("stores nothing when the redirect carries no code", async () => {
    const h = harness();
    const secrets = store();
    wire();
    const b = browser((state) => `state=${state}`);
    const code = await runLogin(["probe"], [], { io: h.io, loadAdapter, openStore: () => secrets, openUrl: b.openUrl });
    expect(code).toBe(1);
    expect(secrets.written.size).toBe(0);
    expect(h.err.join("\n")).toContain("no authorization code");
  });

  it("times out, stores nothing, and releases the port", async () => {
    const h = harness();
    const secrets = store();
    wire();
    let redirectUri = "";
    const code = await runLogin(["probe"], [], {
      io: h.io,
      loadAdapter,
      openStore: () => secrets,
      loopbackTimeoutMs: 30,
      openUrl: (url) => void (redirectUri = new URL(url).searchParams.get("redirect_uri") as string),
    });

    expect(code).toBe(1);
    expect(secrets.written.size).toBe(0);
    expect(h.err.join("\n")).toContain("No sign-in came back");
    await expect(hit(redirectUri)).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("refuses an invalid --port before doing anything", async () => {
    for (const value of ["0", "65536", "abc", "-1", "80.5"]) {
      const h = harness();
      const code = await runLogin(["probe"], ["--port", value], { io: h.io, loadAdapter, openStore: store });
      expect(code).toBe(1);
      expect(h.err.join("\n")).toContain("--port expects");
    }
  });

  it("reports a port that is already taken", async () => {
    const h = harness();
    const taken = await startLoopbackListener({ timeoutMs: 1000 });
    try {
      const port = Number(new URL(taken.redirectUri).port);
      const code = await runLogin(["probe"], ["--port", String(port)], { io: h.io, loadAdapter, openStore: store });
      expect(code).toBe(1);
      expect(h.err.join("\n")).toContain("already in use");
    } finally {
      await taken.close();
    }
  });

  it("refuses --port for a connector that declares its own redirect", async () => {
    const h = harness();
    const code = await runLogin(["probe"], ["--port", "8123"], {
      io: h.io,
      loadAdapter: async () => adapterWith(SPEC),
      openStore: () => fakeStore(),
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("--port only applies");
  });

  it("names the credential field when the client id is missing, without listening", async () => {
    const h = harness();
    const code = await runLogin(["probe"], [], { io: h.io, loadAdapter, openStore: () => fakeStore() });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain('"clientId"');
  });
});

describe("startLoopbackListener", () => {
  const open: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((listener) => listener.close()));
  });

  async function start(timeoutMs = 5000) {
    const listener = await startLoopbackListener({ timeoutMs });
    open.push(listener);
    const port = new URL(listener.redirectUri).port;
    return { listener, port };
  }

  function request(port: string, path: string, headers: Record<string, string> = {}, method = "GET") {
    return new Promise<number>((resolve, reject) => {
      const req = get(`http://127.0.0.1:${port}${path}`, { headers, method, agent: false }, (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      });
      req.on("error", reject);
    });
  }

  it("binds the IP literal only", async () => {
    const { listener } = await start();
    expect(listener.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+\/oauth\/callback$/);
  });

  it("ignores other paths and wrong Host headers, and keeps waiting", async () => {
    const { listener, port } = await start();
    expect(await request(port, "/favicon.ico")).toBe(404);
    expect(await request(port, "/oauth/callback?code=x&state=y", { host: "evil.example" })).toBe(403);
    const waiting = listener.capture("https://auth.example/?state=s", "");
    expect(await request(port, "/oauth/callback?code=c&state=s")).toBe(200);
    await expect(waiting).resolves.toEqual({ code: "c", state: "s" });
  });

  it("answers a second callback with an error and does not change the outcome", async () => {
    const { listener, port } = await start();
    const waiting = listener.capture("https://auth.example/?state=s", "");
    await request(port, "/oauth/callback?code=first&state=s");
    expect(await request(port, "/oauth/callback?code=second&state=s")).toBe(400);
    await expect(waiting).resolves.toEqual({ code: "first", state: "s" });
  });

  it("turns away callbacks before it is armed, or with another state, and keeps waiting", async () => {
    const { listener, port } = await start();
    expect(await request(port, "/oauth/callback?error=access_denied&state=s")).toBe(400);
    const waiting = listener.capture("https://auth.example/?state=s", "");
    expect(await request(port, "/oauth/callback?error=access_denied&state=guess")).toBe(400);
    expect(await request(port, "/oauth/callback?code=c&state=s")).toBe(200);
    await expect(waiting).resolves.toEqual({ code: "c", state: "s" });
  });

  it("can be closed twice", async () => {
    const { listener } = await start();
    await listener.close();
    await expect(listener.close()).resolves.toBeUndefined();
  });
});
