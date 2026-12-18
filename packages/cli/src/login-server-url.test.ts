import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
  SecretStore,
  defineAdapter,
  type Adapter,
  type AdapterSession,
  type BrowserLoginSpec,
  type LoginIO,
} from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJsonLogin } from "./login-io.js";
import { captureFieldWithBrowser, runLogin } from "./login.js";

/**
 * A browser sign-in against a server the person hosts: the address is asked for
 * first, the sign-in opens against it, and the address and the token it
 * produced are kept together or not at all.
 */

const SPEC: BrowserLoginSpec = {
  startUrl: { from: "serverUrl", path: "/user/cli-and-api" },
  capture: { method: "POST", path: "/api/user/token", body: "text", into: "token" },
};
const FIELDS = [
  { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", description: "Server", secret: false, required: true, kind: "serverUrl" as const },
  { name: "token", env: "PONTIX_CI_TOKEN", description: "Token", secret: true, required: true, setBy: "login" as const },
  { name: "backupToken", env: "PONTIX_CI_BACKUP_TOKEN", description: "Backup", secret: true, required: false },
];
const TOKEN = "tok-9f2c-secret";

function adapter(browserLogin: BrowserLoginSpec = SPEC): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "ci",
    displayName: "CI",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: FIELDS },
    browserLogin,
    tools: [],
    async createSession() {
      return { async close() {} } as unknown as AdapterSession;
    },
  });
}

let dir: string;
let store: SecretStore;
beforeEach(() => {
  vi.stubEnv("PONTIX_LOGIN_CDP_URL", "");
  vi.stubEnv("PONTIX_LOGIN_VIEW_URL", "");
  dir = mkdtempSync(join(tmpdir(), "pontix-login-url-"));
  store = SecretStore.open(join(dir, "secrets.json"), "0123456789abcdef0123456789abcdef");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function terminal(answers: string[], locale = "en") {
  const asked: string[] = [];
  const said: string[] = [];
  const controller = new AbortController();
  return {
    asked,
    said,
    make: () => ({
      io: {
        say: (text: string) => void said.push(text),
        ask: async (prompt: string) => {
          asked.push(prompt);
          return answers.shift() ?? "";
        },
        confirm: async () => true,
        showQr: () => undefined,
        signal: controller.signal,
        locale,
      } satisfies LoginIO,
      abort: () => controller.abort(),
      close: () => undefined,
    }),
  };
}

function harness() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) } };
}

const login = (
  h: ReturnType<typeof harness>,
  t: ReturnType<typeof terminal>,
  captureField: (spec: BrowserLoginSpec, signal: AbortSignal) => Promise<string>,
  extra: { env?: NodeJS.ProcessEnv; adapter?: Adapter<AdapterSession> } = {},
) =>
  runLogin(["ci"], [], {
    io: h.io,
    isTty: true,
    env: extra.env ?? {},
    terminal: t.make,
    captureField,
    loadAdapter: async () => extra.adapter ?? adapter(),
    openStore: () => store,
  });

describe("pontix login against a self-hosted server", () => {
  it("asks for the address first, opens the sign-in on it, and stores both without printing the token", async () => {
    const h = harness();
    const t = terminal(["https://CI.example.com/woodpecker"]);
    const order: string[] = [];
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => {
      order.push("browser");
      return TOKEN;
    });
    const asking = t.make;
    t.make = () => {
      const made = asking();
      const ask = made.io.ask;
      return { ...made, io: { ...made.io, ask: async (prompt: string) => (order.push("ask"), ask(prompt)) } };
    };

    expect(await login(h, t, captured)).toBe(0);

    expect(order).toEqual(["ask", "browser"]);
    const spec = captured.mock.calls[0]?.[0] as BrowserLoginSpec;
    expect(spec.startUrl).toBe("https://ci.example.com/woodpecker/user/cli-and-api");
    expect(spec.capture.path).toBe("/woodpecker/api/user/token");
    expect(store.get("ci", "serverUrl")).toBe("https://ci.example.com/woodpecker/");
    expect(store.get("ci", "token")).toBe(TOKEN);
    expect([...h.out, ...h.err, ...t.said, ...t.asked].join("\n")).not.toContain(TOKEN);
    expect(t.said.join("\n")).toContain("ci.example.com");
  });

  it.each(["http://ci.example.com", "https://user:pw@ci.example.com", "https://ci.example.com/?a=1", "https://ci.example.com/../x"])(
    "asks again after %s, and opens nothing for it",
    async (bad) => {
      const h = harness();
      const t = terminal([bad, "https://ci.example.com"]);
      const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
      expect(await login(h, t, captured)).toBe(0);
      expect(t.asked).toHaveLength(2);
      expect(t.said.join("\n")).not.toContain(bad);
      expect(captured.mock.calls[0]?.[0].startUrl).toBe("https://ci.example.com/user/cli-and-api");
    },
  );

  it("gives up after three wrong answers and stores nothing", async () => {
    const h = harness();
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    expect(await login(h, terminal(["http://a", "http://b", "http://c"]), captured)).toBe(1);
    expect(captured).not.toHaveBeenCalled();
    expect(store.fieldsFor("ci")).toEqual([]);
    expect(h.err.join("\n")).toContain("Nothing was stored");
  });

  it("keeps the saved address on Enter and leaves the other fields alone", async () => {
    store.set("ci", "serverUrl", "https://ci.example.com/");
    store.set("ci", "token", "old-token");
    store.set("ci", "backupToken", "kept");
    const t = terminal([""]);
    const h = harness();
    expect(await login(h, t, async () => TOKEN)).toBe(0);
    expect(t.asked[0]).toContain("press Enter to keep https://ci.example.com/");
    expect(store.get("ci", "token")).toBe(TOKEN);
    expect(store.get("ci", "backupToken")).toBe("kept");
    expect(h.out.join("\n")).not.toContain("Discarded");
  });

  it("discards what was saved for the old server, in the same write, when the address changes", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/");
    store.set("ci", "token", "old-token");
    store.set("ci", "backupToken", "old-backup");
    const h = harness();
    expect(await login(h, terminal(["https://new.example.com"]), async () => TOKEN)).toBe(0);

    expect(store.get("ci", "serverUrl")).toBe("https://new.example.com/");
    expect(store.get("ci", "token")).toBe(TOKEN);
    expect(store.get("ci", "backupToken")).toBeUndefined();
    expect(h.out.join("\n")).toContain("Discarded backupToken");
    expect(h.out.join("\n")).not.toContain("old-backup");
  });

  it("does not store the new address beside the old token when the sign-in fails", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/");
    store.set("ci", "token", "old-token");
    const h = harness();
    const code = await login(h, terminal(["https://new.example.com"]), async () => {
      throw new Error("The browser window was closed before the sign-in finished.");
    });

    expect(code).toBe(1);
    expect(store.get("ci", "serverUrl")).toBe("https://old.example.com/");
    expect(store.get("ci", "token")).toBe("old-token");
  });

  it("keeps each account's slot to itself", async () => {
    store.set("ci", "serverUrl", "https://old.example.com/", "work");
    store.set("ci", "token", "work-token", "work");
    store.set("ci", "serverUrl", "https://main.example.com/");
    store.set("ci", "token", "main-token");
    const h = harness();
    const code = await runLogin(["ci"], [], {
      io: h.io,
      isTty: true,
      env: {},
      account: "work",
      terminal: terminal(["https://new.example.com"]).make,
      captureField: async () => TOKEN,
      loadAdapter: async () => adapter(),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(store.get("ci", "token", "work")).toBe(TOKEN);
    expect(store.get("ci", "serverUrl")).toBe("https://main.example.com/");
    expect(store.get("ci", "token")).toBe("main-token");
  });

  it("uses an address from the environment without asking, and cannot change it", async () => {
    const t = terminal([]);
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    const h = harness();
    expect(await login(h, t, captured, { env: { PONTIX_CI_SERVER_URL: "https://ci.example.com/sub" } })).toBe(0);
    expect(t.asked).toEqual([]);
    expect(captured.mock.calls[0]?.[0].startUrl).toBe("https://ci.example.com/sub/user/cli-and-api");
    expect(store.get("ci", "token")).toBe(TOKEN);
    // The address the token came from is recorded, normalised, so a later change of address can drop it.
    expect(store.get("ci", "serverUrl")).toBe("https://ci.example.com/sub/");
  });

  it("drops what was saved for another address when the login was pinned to the environment's", async () => {
    store.set("ci", "backupToken", "for-nobody-in-particular");
    const h = harness();
    expect(await login(h, terminal([]), async () => TOKEN, { env: { PONTIX_CI_SERVER_URL: "https://b.example.com" } })).toBe(0);
    expect(store.get("ci", "serverUrl")).toBe("https://b.example.com/");
    expect(store.get("ci", "token")).toBe(TOKEN);
    expect(store.get("ci", "backupToken")).toBeUndefined();
  });

  it("stores nothing when the saved address changed while the sign-in was open", async () => {
    store.set("ci", "serverUrl", "https://a.example.com/");
    store.set("ci", "token", "for-a");
    const h = harness();
    const code = await login(h, terminal([""]), async () => {
      // Saved in the panel meanwhile.
      store.update("ci", undefined, () => ({ set: { serverUrl: "https://b.example.com/" }, forget: ["token"] }));
      store.set("ci", "backupToken", "for-b");
      return TOKEN;
    });
    expect(code).toBe(1);
    expect(h.err.join("\n")).toContain("changed while you were signing in");
    expect(store.get("ci", "serverUrl")).toBe("https://b.example.com/");
    expect(store.get("ci", "token")).toBeUndefined();
    expect(store.get("ci", "backupToken")).toBe("for-b");
    expect(h.err.join("\n")).not.toContain(TOKEN);
  });

  it("refuses an address in Spanish by its code, not in English", async () => {
    const t = terminal(["http://ci.example.com", "https://ci.example.com"], "es");
    await login(harness(), t, async () => TOKEN);
    expect(t.said.join("\n")).toContain("debe empezar por https://");
    expect(t.said.join("\n")).not.toContain("must start with");
  });

  it("refuses a bad address in the environment before opening a browser", async () => {
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    const h = harness();
    expect(await login(h, terminal([]), captured, { env: { PONTIX_CI_SERVER_URL: "http://ci.example.com" } })).toBe(1);
    expect(captured).not.toHaveBeenCalled();
    expect(h.err.join("\n")).toContain("PONTIX_CI_SERVER_URL");
  });

  it("asks in Spanish for a person who reads it", async () => {
    const t = terminal(["https://ci.example.com"], "es");
    await login(harness(), t, async () => TOKEN);
    expect(t.asked[0]).toContain("Dirección del servidor");
  });

  it("refuses a declaration with a relative address and no server URL field before asking anything", async () => {
    const noUrl = defineAdapter<AdapterSession>({
      id: "ci",
      displayName: "CI",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [FIELDS[1]!] },
      browserLogin: SPEC,
      tools: [],
      async createSession() {
        return { async close() {} } as unknown as AdapterSession;
      },
    });
    const t = terminal([]);
    const h = harness();
    expect(await login(h, t, async () => TOKEN, { adapter: noUrl })).toBe(1);
    expect(t.asked).toEqual([]);
    expect(h.err.join("\n")).toContain("serverUrl");
  });

  it("does not change a connector with a fixed address: no question, same call", async () => {
    const fixed: BrowserLoginSpec = {
      startUrl: "https://shop.example.test/",
      capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "token" },
    };
    const plain = defineAdapter<AdapterSession>({
      id: "ci",
      displayName: "CI",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [FIELDS[1]!] },
      browserLogin: fixed,
      tools: [],
      async createSession() {
        return { async close() {} } as unknown as AdapterSession;
      },
    });
    const t = terminal([]);
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    expect(await login(harness(), t, captured, { adapter: plain })).toBe(0);
    expect(t.asked).toEqual([]);
    expect(captured).toHaveBeenCalledWith(fixed, expect.anything());
    expect(store.fieldsFor("ci")).toEqual(["token"]);
  });
});

describe("pontix login --io=json against a self-hosted server", () => {
  function wire() {
    const input = new PassThrough();
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });
    return { input, lines, output };
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it("signs in against the saved address without asking again", async () => {
    store.set("ci", "serverUrl", "https://ci.example.com/");
    const w = wire();
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    const code = await runLogin(["ci"], ["--io=json"], {
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      captureField: captured,
      loadAdapter: async () => adapter(),
      openStore: () => store,
    });
    expect(code).toBe(0);
    expect(captured.mock.calls[0]?.[0].startUrl).toBe("https://ci.example.com/user/cli-and-api");
    expect(w.lines.join("\n")).not.toContain('"type":"ask"');
    expect(w.lines.join("\n")).not.toContain(TOKEN);
  });

  it("asks when no address is saved, and the answer is checked like any other", async () => {
    const w = wire();
    const done = runLogin(["ci"], ["--io=json"], {
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      captureField: async () => TOKEN,
      loadAdapter: async () => adapter(),
      openStore: () => store,
    });
    await tick();
    w.input.write('{"id":"1","value":"http://nope.example.com"}\n');
    await tick();
    w.input.write('{"id":"2","value":"https://ci.example.com"}\n');
    expect(await done).toBe(0);
    expect(store.get("ci", "serverUrl")).toBe("https://ci.example.com/");
  });

  it("fails clearly when the saved address is no longer acceptable", async () => {
    store.set("ci", "serverUrl", "http://old.example.com/");
    const w = wire();
    const captured = vi.fn(async (_spec: BrowserLoginSpec, _signal: AbortSignal) => TOKEN);
    const code = await runLogin(["ci"], ["--io=json"], {
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output }),
      captureField: captured,
      loadAdapter: async () => adapter(),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(captured).not.toHaveBeenCalled();
    expect(w.lines.join("\n")).toContain("must start with https://");
  });
});

describe("a refused server address, in the language of the prompt", () => {
  it("is said in Spanish, from the code core gives, and asked for again", async () => {
    const h = harness();
    const t = terminal(["http://ci.example.com", "https://ci.example.com/a\\b", "https://ci.example.com"], "es");
    expect(await login(h, t, async () => TOKEN)).toBe(0);
    expect(t.said).toContain("La dirección del servidor debe empezar por https://. No se admite http sin cifrar.");
    expect(t.said.join("\n")).toMatch(/barras invertidas/);
    expect(t.said.join("\n")).not.toMatch(/must start with|not allowed/i);
    expect(store.get("ci", "serverUrl")).toBe("https://ci.example.com/");
  });

  it("is said in English by core's own message when the prompt is English", async () => {
    const h = harness();
    const t = terminal(["http://ci.example.com", "https://ci.example.com"], "en");
    expect(await login(h, t, async () => TOKEN)).toBe(0);
    expect(t.said.join("\n")).toMatch(/must start with https:\/\//);
  });

  it("explains a saved address that is no longer acceptable in Spanish too", async () => {
    store.set("ci", "serverUrl", "http://old.example.com/");
    const lines: string[] = [];
    const output = new Writable({
      write(chunk, _e, done) {
        lines.push(...String(chunk).split("\n").filter((line) => line !== ""));
        done();
      },
    });
    const w = { input: new PassThrough(), lines, output };
    const code = await runLogin(["ci"], ["--io=json"], {
      env: {},
      jsonLogin: () => createJsonLogin({ input: w.input, output: w.output, locale: "es" }),
      captureField: async () => TOKEN,
      loadAdapter: async () => adapter(),
      openStore: () => store,
    });
    expect(code).toBe(1);
    expect(w.lines.join("\n")).toContain("La dirección del servidor debe empezar por https://");
    expect(w.lines.join("\n")).toContain("Guarda una dirección nueva");
  });
});

describe("the browser capture of a text token", () => {
  type Handler = (arg?: unknown) => void;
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
  const RESOLVED: BrowserLoginSpec = {
    startUrl: "https://ci.example.com/sub/user/cli-and-api",
    capture: { method: "POST", path: "/sub/api/user/token", body: "text", into: "token" },
  };
  const URL_OK = "https://ci.example.com/sub/api/user/token";
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  function response(method: string, url: string, status: number, body: string, contentType: string | null = "text/plain; charset=utf-8") {
    return {
      request: () => ({ method: () => method, url: () => url }),
      url: () => url,
      status: () => status,
      headers: () => (contentType === null ? {} : { "content-type": contentType }),
      text: vi.fn(async () => body),
    };
  }

  function start() {
    const page = new FakePage();
    const pw = {
      chromium: { launch: async () => ({ newPage: async () => page, close: async () => undefined }) },
    } as unknown as Parameters<typeof captureFieldWithBrowser>[0];
    const result = captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal);
    const settled = result.then(
      (value) => ({ value }),
      (error: Error) => ({ error }),
    );
    return { page, settled };
  }

  it("keeps the whole text body of the one declared response", async () => {
    const { page, settled } = start();
    await tick();
    page.emit("response", response("POST", URL_OK, 200, `${TOKEN}\n`));
    expect(await settled).toEqual({ value: TOKEN });
    expect(page.visited).toEqual(["https://ci.example.com/sub/user/cli-and-api"]);
  });

  it("ignores another origin, another path, another method and a failed status, without reading them", async () => {
    const { page, settled } = start();
    await tick();
    const ignored = [
      response("POST", "https://evil.test/sub/api/user/token", 200, "evil"),
      response("POST", "https://ci.example.com/api/user/token", 200, "no-sub-path"),
      response("POST", "https://ci.example.com/sub/api/user/other", 200, "other-path"),
      response("GET", URL_OK, 200, "get"),
      response("POST", URL_OK, 401, "unauthorized"),
      response("POST", URL_OK, 302, ""),
    ];
    for (const each of ignored) page.emit("response", each);
    await tick();
    for (const each of ignored) expect(each.text).not.toHaveBeenCalled();
    page.emit("response", response("POST", URL_OK, 200, "GOOD"));
    expect(await settled).toEqual({ value: "GOOD" });
  });

  it.each([
    ["an HTML page", "<!doctype html><html>Sign in</html>", "text/plain"],
    ["HTML served as HTML", TOKEN, "text/html"],
    ["JSON", TOKEN, "application/json"],
    ["no content type", TOKEN, null],
    ["two lines", `${TOKEN}\nsecond`, "text/plain"],
    ["too long", "a".repeat(5000), "text/plain"],
    ["padded with spaces", ` ${TOKEN} `, "text/plain"],
  ])("ends the login with an error that holds nothing of the body for %s", async (_label, body, contentType) => {
    const { page, settled } = start();
    await tick();
    page.emit("response", response("POST", URL_OK, 200, body, contentType));
    const outcome = (await settled) as { error?: Error; value?: string };
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toBeInstanceOf(Error);
    expect(outcome.error?.message).not.toContain(TOKEN);
    expect(outcome.error?.message).toContain("nothing was stored");
  });

  describe("a server that cannot be reached", () => {
    const failing = (message: string) => {
      const page = new FakePage();
      page.goto = async () => {
        throw new Error(message);
      };
      const pw = {
        chromium: { launch: async () => ({ newPage: async () => page, close: async () => undefined }) },
      } as unknown as Parameters<typeof captureFieldWithBrowser>[0];
      return { page, pw };
    };

    it.each(["net::ERR_NAME_NOT_RESOLVED at https://ci.example.com/", "net::ERR_CONNECTION_REFUSED", "net::ERR_CERT_AUTHORITY_INVALID", "net::ERR_TIMED_OUT", "net::ERR_CONNECTION_CLOSED", "net::ERR_EMPTY_RESPONSE", "page.goto: Timeout 30000ms exceeded."])(
      "ends the wait with a message that has no address in it, for %s",
      async (message) => {
        const { pw } = failing(message);
        const error = await captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal, { selfHosted: true }).catch((e: Error) => e);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain("Could not reach the server");
        expect((error as Error).message).not.toContain("ci.example.com");
      },
    );

    it("keeps waiting after an aborted navigation, which a redirect causes", async () => {
      const { page, pw } = failing("net::ERR_ABORTED");
      const result = captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal, { selfHosted: true });
      const settled = result.then((value) => ({ value }), (error: Error) => ({ error }));
      await tick();
      page.emit("response", response("POST", URL_OK, 200, TOKEN));
      expect(await settled).toEqual({ value: TOKEN });
    });

    it("keeps waiting once a page has loaded", async () => {
      const { page, pw } = failing("net::ERR_CONNECTION_RESET");
      page.goto = async () => {
        page.emit("load");
        throw new Error("net::ERR_CONNECTION_RESET");
      };
      const result = captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal, { selfHosted: true });
      const settled = result.then((value) => ({ value }), (error: Error) => ({ error }));
      await tick();
      page.emit("response", response("POST", URL_OK, 200, TOKEN));
      expect(await settled).toEqual({ value: TOKEN });
    });

    it("keeps waiting when the server answered but its page is slow to load", async () => {
      const { page, pw } = failing("");
      page.goto = async () => {
        page.emit("response", response("GET", "https://ci.example.com/", 200, "<html>"));
        throw new Error("page.goto: Timeout 30000ms exceeded.");
      };
      const result = captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal, { selfHosted: true });
      const settled = result.then((value) => ({ value }), (error: Error) => ({ error }));
      await tick();
      page.emit("response", response("POST", URL_OK, 200, TOKEN));
      expect(await settled).toEqual({ value: TOKEN });
    });

    it("is swallowed for a connector's own fixed address, as before", async () => {
      const { page, pw } = failing("net::ERR_NAME_NOT_RESOLVED");
      const result = captureFieldWithBrowser(pw, RESOLVED, new AbortController().signal);
      const settled = result.then((value) => ({ value }), (error: Error) => ({ error }));
      await tick();
      page.emit("response", response("POST", URL_OK, 200, TOKEN));
      expect(await settled).toEqual({ value: TOKEN });
    });
  });

  it("refuses a declaration that was never resolved", async () => {
    const pw = { chromium: { launch: async () => ({ newPage: async () => new FakePage(), close: async () => undefined }) } } as unknown as Parameters<typeof captureFieldWithBrowser>[0];
    await expect(captureFieldWithBrowser(pw, SPEC, new AbortController().signal)).rejects.toThrow(/not resolved/);
  });
});
