import { defineAdapter, type Adapter, type AdapterSession, type OAuthSpec, type SecretStore } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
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
