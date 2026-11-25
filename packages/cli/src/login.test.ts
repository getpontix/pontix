import { PassThrough, Writable } from "node:stream";
import {
  defineAdapter,
  type Adapter,
  type AdapterSession,
  type LoginIO,
  type OAuthSpec,
  type SecretStore,
} from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJsonLogin } from "./login-io.js";
import { captureWithBrowser, matchesRedirect, parseRedirect, runLogin } from "./login.js";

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

afterEach(() => {
  vi.unstubAllGlobals();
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

  it("says so when the connector has no custom-scheme login", async () => {
    for (const oauth of [undefined, (({ redirectUri: _drop, ...rest }) => rest)(SPEC) as OAuthSpec]) {
      const h = harness();
      const code = await runLogin(["probe"], [], { io: h.io, loadAdapter: async () => adapterWith(oauth) });
      expect(code).toBe(1);
      expect(h.err.join("\n")).toContain("no browser login of this kind");
    }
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
