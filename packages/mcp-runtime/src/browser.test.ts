import { PontixError, RateLimiter, defineAdapter, type Adapter, type AdapterContext, type AdapterSession, type createLogger } from "@pontix/core";
import { describe, expect, it, vi } from "vitest";
import { BrowserPool, type PwModule } from "./browser.js";
import { ModuleRuntime } from "./runtime.js";
import { startModules } from "./server.js";

const SHOP = "https://www.shop.test";

// What `loadPlaywright` imports for a pool a runtime creates for itself.
const mocked = vi.hoisted(() => ({ connectOverCDP: vi.fn(), launch: vi.fn() }));
vi.mock("playwright-core", () => ({ chromium: mocked }));

/** A Playwright that opens nothing: it records what the host asked of it. */
function fakePlaywright(options: { pageUrl?: (visited: string) => string; fetched?: unknown; failures?: Error[] } = {}) {
  const evaluated: Array<{ fn: (arg: never) => unknown; arg: unknown }> = [];
  const contexts: Array<{ close: ReturnType<typeof vi.fn>; newPage: ReturnType<typeof vi.fn>; pages: Array<{ goto: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> }> = [];
  const disconnected: Array<() => void> = [];
  type FakePage = { goto: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
  const newPageIn = (pages: FakePage[]) => async () => {
    let visited = "";
    const page = {
      on: vi.fn(),
      goto: vi.fn(async (url: string) => {
        visited = url;
      }),
      url: () => options.pageUrl?.(visited) ?? visited,
      waitForLoadState: vi.fn(async () => undefined),
      evaluate: vi.fn(async (fn: (arg: never) => unknown, arg: unknown) => {
        evaluated.push({ fn, arg });
        const failure = options.failures?.shift();
        if (failure !== undefined) throw failure;
        return options.fetched ?? { status: 200, contentType: "application/json", text: "{}" };
      }),
      close: vi.fn(async () => undefined),
    };
    pages.push(page);
    return page;
  };
  // The browser's own default window, as a CDP connection sees it.
  const defaultPages: FakePage[] = [];
  const defaultContext = { close: vi.fn(async () => undefined), pages: () => defaultPages, newPage: vi.fn(newPageIn(defaultPages)) };
  const browser = {
    contexts: vi.fn(() => [defaultContext]),
    newPage: vi.fn(),
    on: vi.fn((_event: string, handler: () => void) => {
      disconnected.push(handler);
    }),
    isConnected: vi.fn(() => true),
    newContext: vi.fn(async () => {
      const context = {
        close: vi.fn(async () => undefined),
        pages: [] as Array<{ goto: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
        newPage: vi.fn(async () => newPageIn(context.pages)()),
      };
      contexts.push(context);
      return context;
    }),
    close: vi.fn(async () => undefined),
  };
  const launch = vi.fn(async () => browser);
  const connectOverCDP = vi.fn(async () => browser);
  const pw = { chromium: { launch, connectOverCDP } } as unknown as PwModule;
  return { pw, launch, connectOverCDP, browser, contexts, defaultContext, defaultPages, evaluated, disconnected };
}

function pool(pw: PwModule, env: NodeJS.ProcessEnv = {}) {
  return new BrowserPool(env, async () => pw);
}

describe("a browser host", () => {
  it("refuses an origin the adapter did not declare, and opens nothing", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);

    await expect(host.open("https://evil.test/")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(host.open("http://www.shop.test/")).rejects.toBeInstanceOf(PontixError);
    expect(fake.launch).not.toHaveBeenCalled();
  });

  it("navigates to the page and waits for it to load", async () => {
    const fake = fakePlaywright();
    await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/home`);

    expect(fake.contexts[0]?.pages[0]?.goto).toHaveBeenCalledWith(`${SHOP}/home`, { waitUntil: "load" });
  });

  it("closes the page and says so when it does not load", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);
    const pageClose = vi.fn(async () => undefined);
    fake.browser.newContext.mockImplementationOnce((async () => ({
      close: async () => undefined,
      newPage: async () => ({ goto: async () => Promise.reject(new Error("net::ERR_FAILED\nlog")), close: pageClose }),
    })) as never);

    await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({ code: "upstream_unavailable", message: expect.stringContaining("net::ERR_FAILED") });
    expect(pageClose).toHaveBeenCalledTimes(1);
    expect(fake.browser.close).not.toHaveBeenCalled();
  });

  it.each([
    ["a protocol-relative path", "//evil.test/x"],
    ["an absolute URL", "http://x"],
    ["a path without a leading slash", "api/x"],
  ])("refuses %s in a page fetch", async (_label, path) => {
    const fake = fakePlaywright();
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);

    await expect(page.fetch(path)).rejects.toMatchObject({ code: "invalid_input" });
    expect(fake.evaluated).toEqual([]);
  });

  it("refuses a method other than GET and POST, and a GET with a body", async () => {
    const fake = fakePlaywright();
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);

    await expect(page.fetch("/x", { method: "DELETE" as "GET" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(page.fetch("/x", { body: "a=b" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses to fetch once the page has left the declared origins", async () => {
    const fake = fakePlaywright({ pageUrl: () => "https://elsewhere.test/landed" });
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);

    await expect(page.fetch("/api")).rejects.toMatchObject({ code: "upstream_unavailable" });
    expect(fake.evaluated).toEqual([]);
  });

  it("returns the page's answer as it came", async () => {
    const answer = { status: 404, contentType: null, text: "gone" };
    const fake = fakePlaywright({ fetched: answer });
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);

    await expect(page.fetch("/api")).resolves.toEqual(answer);
  });

  describe("a page that navigates under a fetch", () => {
    const destroyed = () => new Error("page.evaluate: Execution context was destroyed, most likely because of a navigation.");

    it("waits for the load state and retries once", async () => {
      const fake = fakePlaywright({ failures: [destroyed()] });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api")).resolves.toEqual({ status: 200, contentType: "application/json", text: "{}" });

      const opened = fake.contexts[0]?.pages[0] as unknown as { waitForLoadState: ReturnType<typeof vi.fn> };
      expect(opened.waitForLoadState).toHaveBeenCalledWith("load", { timeout: 10_000 });
      expect(fake.evaluated).toHaveLength(2);
    });

    it("gives up after a second navigation failure", async () => {
      const fake = fakePlaywright({ failures: [destroyed(), destroyed()] });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api")).rejects.toMatchObject({ code: "upstream_unavailable" });
      expect(fake.evaluated).toHaveLength(2);
    });

    it("never sends a POST twice", async () => {
      const fake = fakePlaywright({ failures: [destroyed()] });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api", { method: "POST", body: "{}" })).rejects.toThrow("Execution context was destroyed");
      expect(fake.evaluated).toHaveLength(1);
    });

    it("does not retry an error that only mentions a navigation", async () => {
      const fake = fakePlaywright({ failures: [new Error("page.evaluate: navigation timeout in page script")] });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api")).rejects.toThrow("navigation timeout");
      expect(fake.evaluated).toHaveLength(1);
    });

    it("does not retry another error", async () => {
      const fake = fakePlaywright({ failures: [new Error("boom")] });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api")).rejects.toThrow("boom");
      expect(fake.evaluated).toHaveLength(1);
    });

    it("refuses to retry when the page ended up off its declared origins", async () => {
      // The page is on its origin for the first attempt, and elsewhere after it failed.
      const fake: ReturnType<typeof fakePlaywright> = fakePlaywright({
        failures: [destroyed()],
        pageUrl: (visited) => (fake.evaluated.length > 0 ? "https://evil.test/" : visited),
      });
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
      await expect(page.fetch("/api")).rejects.toMatchObject({ code: "upstream_unavailable" });
    });
  });

  it("runs one fixed function in the page, with the path, method, headers and body, same-origin", async () => {
    const fake = fakePlaywright();
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
    await page.fetch("/api?a=1", { method: "POST", headers: { "x-a": "b" }, body: "q=1" });

    const call = fake.evaluated[0];
    expect(call?.arg).toEqual({
      target: "/api?a=1",
      cors: false,
      method: "POST",
      headers: { "x-a": "b" },
      body: "q=1",
      responseType: "text",
      maxBytes: 20 * 1024 * 1024,
    });

    const seen: Array<[string, RequestInit]> = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      seen.push([path, init]);
      return { status: 201, headers: { get: () => "text/plain" }, text: async () => "ok" };
    });
    try {
      await expect((call?.fn as (arg: unknown) => Promise<unknown>)(call?.arg)).resolves.toEqual({ status: 201, contentType: "text/plain", text: "ok" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen[0]?.[0]).toBe("/api?a=1");
    expect(seen[0]?.[1]).toMatchObject({ method: "POST", credentials: "same-origin", body: "q=1" });
  });

  it("reads the bytes of a same-origin path with one fixed function, and closes the page", async () => {
    const fake = fakePlaywright({ fetched: { status: 200, contentType: "image/png", base64: Buffer.from([1, 2, 3]).toString("base64"), tooLarge: false } });
    const result = await pool(fake.pw).fetchBytes("shop", [SHOP], `${SHOP}/`, "/favicon.ico", 1000);

    expect(result).toEqual({ status: 200, contentType: "image/png", bytes: Uint8Array.from([1, 2, 3]), tooLarge: false });
    expect(fake.evaluated[0]?.arg).toEqual({ path: "/favicon.ico", maxBytes: 1000, timeoutMs: 15_000 });
    expect(fake.contexts[0]?.pages[0]?.close).toHaveBeenCalledTimes(1);

    const call = fake.evaluated[0];
    vi.stubGlobal("fetch", async () => ({
      status: 200,
      headers: { get: () => "image/png" },
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
    }));
    try {
      await expect((call?.fn as (arg: unknown) => Promise<unknown>)(call?.arg)).resolves.toEqual({
        status: 200,
        contentType: "image/png",
        base64: "AQID",
        tooLarge: false,
      });
      await expect((call?.fn as (arg: unknown) => Promise<unknown>)({ path: "/x", maxBytes: 2, timeoutMs: 1000 })).resolves.toMatchObject({ tooLarge: true, base64: "" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses bytes from an origin the caller did not declare, or a cross-origin path", async () => {
    const fake = fakePlaywright();
    await expect(pool(fake.pw).fetchBytes("shop", [SHOP], "https://evil.test/", "/favicon.ico", 10)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(pool(fake.pw).fetchBytes("shop", [SHOP], `${SHOP}/`, "//evil.test/x", 10)).rejects.toMatchObject({ code: "invalid_input" });
    expect(fake.contexts[0]?.pages[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("still refuses an absolute or protocol-relative target on a page's bytes fetch", async () => {
    const fake = fakePlaywright();
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);
    const bytes = (page as unknown as { fetchBytes(path: string, max: number, ms: number): Promise<unknown> }).fetchBytes.bind(page);

    await expect(bytes("https://evil.test/x", 10, 1000)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(bytes("//evil.test/x", 10, 1000)).rejects.toMatchObject({ code: "invalid_input" });
    expect(fake.evaluated).toHaveLength(0);
  });

  it("keeps one context for an adapter across two opens, and starts the browser once", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);

    const first = await host.open(`${SHOP}/a`);
    await first.close();
    await host.open(`${SHOP}/b`);

    expect(fake.launch).toHaveBeenCalledTimes(1);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(1);
    expect(fake.contexts[0]?.pages).toHaveLength(2);
    expect(fake.contexts[0]?.pages[0]?.close).toHaveBeenCalled();
    expect(fake.contexts[0]?.close).not.toHaveBeenCalled();
  });

  it("gives each adapter its own context of the same browser", async () => {
    const fake = fakePlaywright();
    const shared = pool(fake.pw);
    await shared.host("shop", [SHOP]).open(`${SHOP}/`);
    await shared.host("other", ["https://other.test"]).open("https://other.test/");

    expect(fake.launch).toHaveBeenCalledTimes(1);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);
  });

  it("gives the in-page fetch its own deadline, which aborts a response that never comes", async () => {
    const fake = fakePlaywright({ fetched: { status: 200, contentType: null, base64: "", tooLarge: false } });
    await pool(fake.pw).fetchBytes("shop", [SHOP], `${SHOP}/`, "/favicon.ico", 1000, 20);
    const call = fake.evaluated[0];
    expect((call?.arg as { timeoutMs: number }).timeoutMs).toBe(20);

    vi.stubGlobal("fetch", (_path: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    try {
      await expect((call?.fn as (arg: unknown) => Promise<unknown>)(call?.arg)).rejects.toThrow("aborted");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the contexts of two accounts of one adapter apart, and evicting one leaves the other", async () => {
    const fake = fakePlaywright();
    const shared = pool(fake.pw);
    const first = shared.host("shop", [SHOP], "first");
    const second = shared.host("shop", [SHOP], "second");
    await first.open(`${SHOP}/a`);
    await second.open(`${SHOP}/a`);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);

    fake.contexts[0]?.newPage.mockRejectedValueOnce(new Error("context closed"));
    await expect(first.open(`${SHOP}/b`)).rejects.toMatchObject({ code: "upstream_unavailable" });
    await second.open(`${SHOP}/b`);

    expect(fake.contexts[1]?.close).not.toHaveBeenCalled();
    expect(fake.contexts[1]?.pages).toHaveLength(2);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);
    // The primary account has a context of its own too.
    await shared.host("shop", [SHOP]).open(`${SHOP}/`);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(3);
  });

  it("connects over CDP when PONTIX_LOGIN_CDP_URL is set, and launches nothing", async () => {
    const fake = fakePlaywright();
    await pool(fake.pw, { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:9223" }).host("shop", [SHOP]).open(`${SHOP}/`);

    expect(fake.connectOverCDP).toHaveBeenCalledWith("http://127.0.0.1:9223");
    expect(fake.launch).not.toHaveBeenCalled();
  });

  describe("with a human check", () => {
    const CDP = { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:9223" };

    it("opens its pages in the browser's default context, not a context of its own", async () => {
      const fake = fakePlaywright();
      const host = pool(fake.pw, CDP).host("iryo", [SHOP], undefined, { sharedContext: true });
      await host.open(`${SHOP}/a`);

      expect(fake.browser.newContext).not.toHaveBeenCalled();
      expect(fake.defaultContext.newPage).toHaveBeenCalledTimes(1);
      expect(fake.defaultPages[0]?.goto).toHaveBeenCalledWith(`${SHOP}/a`, { waitUntil: "load" });
    });

    it("never closes the default context: a page close and a pool close leave it open", async () => {
      const fake = fakePlaywright();
      const browsers = pool(fake.pw, CDP);
      const page = await browsers.host("iryo", [SHOP], undefined, { sharedContext: true }).open(`${SHOP}/`);

      await page.close();
      await browsers.close();

      expect(fake.defaultPages[0]?.close).toHaveBeenCalledTimes(1);
      expect(fake.defaultContext.close).not.toHaveBeenCalled();
    });

    it("shares the default context between connectors that declare a check, while others keep their own", async () => {
      const fake = fakePlaywright();
      const browsers = pool(fake.pw, CDP);
      await browsers.host("iryo", [SHOP], undefined, { sharedContext: true }).open(`${SHOP}/`);
      await browsers.host("other", [SHOP], "work", { sharedContext: true }).open(`${SHOP}/`);
      await browsers.host("plain", [SHOP]).open(`${SHOP}/`);

      expect(fake.defaultContext.newPage).toHaveBeenCalledTimes(2);
      expect(fake.browser.newContext).toHaveBeenCalledTimes(1);
      expect(fake.contexts[0]?.pages).toHaveLength(1);
    });

    it("is not supported without a CDP browser, and starts nothing", async () => {
      const fake = fakePlaywright();
      const host = pool(fake.pw).host("iryo", [SHOP], undefined, { sharedContext: true });

      await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({
        code: "not_supported",
        message: expect.stringContaining("PONTIX_LOGIN_CDP_URL"),
      });
      expect(fake.launch).not.toHaveBeenCalled();
      expect(fake.connectOverCDP).not.toHaveBeenCalled();
    });

    it("is not supported when the browser shows no default context", async () => {
      const fake = fakePlaywright();
      fake.browser.contexts.mockReturnValue([]);

      await expect(pool(fake.pw, CDP).host("iryo", [SHOP], undefined, { sharedContext: true }).open(`${SHOP}/`)).rejects.toMatchObject({
        code: "not_supported",
      });
    });
  });

  it("exposes the URL the page landed on, redirects included", async () => {
    const fake = fakePlaywright({ pageUrl: () => `${SHOP}/challenge` });
    const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/search`);

    expect(page.url).toBe(`${SHOP}/challenge`);
  });

  describe("a cross-origin page fetch", () => {
    const API = "https://api.shop.test";

    it("runs a CORS request without credentials on a declared origin", async () => {
      const fake = fakePlaywright();
      const page = await pool(fake.pw).host("shop", [SHOP, API]).open(`${SHOP}/`);
      await page.fetch(`${API}/b2c/search`, { method: "POST", headers: { "x-a": "b" }, body: "{}" });

      const call = fake.evaluated[0];
      expect(call?.arg).toEqual({
        target: `${API}/b2c/search`,
        cors: true,
        method: "POST",
        headers: { "x-a": "b" },
        body: "{}",
        responseType: "text",
        maxBytes: 20 * 1024 * 1024,
      });

      const seen: Array<[string, RequestInit]> = [];
      vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
        seen.push([target, init]);
        return { status: 200, headers: { get: () => "application/json" }, text: async () => "{}" };
      });
      try {
        await (call?.fn as (arg: unknown) => Promise<unknown>)(call?.arg);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(seen[0]?.[0]).toBe(`${API}/b2c/search`);
      expect(seen[0]?.[1]).toMatchObject({ mode: "cors", credentials: "omit" });
    });

    it("refuses an absolute URL on an origin that was not declared", async () => {
      const fake = fakePlaywright();
      const page = await pool(fake.pw).host("shop", [SHOP]).open(`${SHOP}/`);

      await expect(page.fetch(`${API}/b2c/search`)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(page.fetch("https://evil.test/x")).rejects.toMatchObject({ code: "invalid_input" });
      expect(fake.evaluated).toEqual([]);
    });

    it("still needs the page to be on a declared origin", async () => {
      const fake = fakePlaywright({ pageUrl: () => "https://elsewhere.test/landed" });
      const page = await pool(fake.pw).host("shop", [SHOP, API]).open(`${SHOP}/`);

      await expect(page.fetch(`${API}/x`)).rejects.toMatchObject({ code: "upstream_unavailable" });
      expect(fake.evaluated).toEqual([]);
    });
  });

  it("says there is no browser when Playwright is missing", async () => {
    const missing = new BrowserPool({}, async () => Promise.reject(new Error("install playwright")));

    await expect(missing.available()).resolves.toBe(false);
    await expect(missing.host("shop", [SHOP]).open(`${SHOP}/`)).rejects.toMatchObject({ code: "not_supported" });
  });

  it("closes the contexts and the browser on shutdown, and offers nothing afterwards", async () => {
    const fake = fakePlaywright();
    const shared = pool(fake.pw);
    const host = shared.host("shop", [SHOP]);
    await host.open(`${SHOP}/`);

    await shared.close();

    expect(fake.contexts[0]?.close).toHaveBeenCalled();
    expect(fake.browser.close).toHaveBeenCalled();
    await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({ code: "not_supported" });
    await expect(shared.available()).resolves.toBe(false);
  });

  it("closes a browser it started when its context cannot be opened, and starts a fresh one next time", async () => {
    const fake = fakePlaywright();
    fake.browser.newContext.mockRejectedValueOnce(new Error("context refused"));
    const host = pool(fake.pw).host("shop", [SHOP]);

    await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({ code: "not_supported" });
    expect(fake.browser.close).toHaveBeenCalledTimes(1);

    await host.open(`${SHOP}/`);
    expect(fake.launch).toHaveBeenCalledTimes(2);
  });

  it("keeps the shared browser and the other adapters' contexts when one adapter's context cannot be opened", async () => {
    const fake = fakePlaywright();
    const shared = pool(fake.pw);
    const shop = shared.host("shop", [SHOP]);
    await shop.open(`${SHOP}/a`);
    fake.browser.newContext.mockRejectedValueOnce(new Error("context refused"));

    await expect(shared.host("other", ["https://other.test"]).open("https://other.test/")).rejects.toMatchObject({ code: "not_supported" });
    await shop.open(`${SHOP}/b`);

    expect(fake.browser.close).not.toHaveBeenCalled();
    expect(fake.launch).toHaveBeenCalledTimes(1);
    expect(fake.contexts[0]?.pages).toHaveLength(2);
  });

  it("retries a browser start that failed under two concurrent cold opens", async () => {
    const fake = fakePlaywright();
    fake.launch.mockRejectedValueOnce(new Error("launch refused"));
    const shared = pool(fake.pw);

    const opens = await Promise.allSettled([
      shared.host("shop", [SHOP]).open(`${SHOP}/`),
      shared.host("other", ["https://other.test"]).open("https://other.test/"),
    ]);
    expect(opens.map((o) => o.status)).toEqual(["rejected", "rejected"]);

    await shared.host("shop", [SHOP]).open(`${SHOP}/`);
    expect(fake.launch).toHaveBeenCalledTimes(2);
  });

  it("maps a page that cannot be opened to upstream_unavailable, and starts a fresh context next time", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);
    const dead = { close: vi.fn(async () => undefined), newPage: async () => Promise.reject(new Error("Target closed\nlog")) };
    fake.browser.newContext.mockImplementationOnce((async () => dead) as never);

    await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({ code: "upstream_unavailable", message: expect.stringContaining("Target closed") });
    expect(dead.close).toHaveBeenCalled();
    await host.open(`${SHOP}/`);

    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);
    expect(fake.launch).toHaveBeenCalledTimes(1);
  });

  it("starts a fresh browser after a page fails on one that is no longer connected", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);
    fake.browser.newContext.mockImplementationOnce((async () => ({ close: async () => undefined, newPage: async () => Promise.reject(new Error("gone")) })) as never);
    fake.browser.isConnected.mockReturnValueOnce(false);

    await expect(host.open(`${SHOP}/`)).rejects.toMatchObject({ code: "upstream_unavailable" });
    await host.open(`${SHOP}/`);

    expect(fake.launch).toHaveBeenCalledTimes(2);
  });

  it("relaunches after the browser disconnects, with fresh contexts", async () => {
    const fake = fakePlaywright();
    const host = pool(fake.pw).host("shop", [SHOP]);
    await host.open(`${SHOP}/`);

    for (const handler of fake.disconnected) handler();
    await host.open(`${SHOP}/`);

    expect(fake.launch).toHaveBeenCalledTimes(2);
    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);
  });

  it("refuses a malformed declaration when the host is built", () => {
    expect(() => pool(fakePlaywright().pw).host("shop", ["https://www.shop.test/path"])).toThrow(/origin only/);
  });
});

describe("an adapter's context.browser in a runtime", () => {
  function adapterWith(
    origins: readonly string[] | undefined,
    seen: AdapterContext[],
    humanCheck?: { url: string; cookie: string },
  ): Adapter<AdapterSession> {
    return defineAdapter<AdapterSession>({
      id: "shop",
      displayName: "Shop",
      homepage: SHOP,
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      ...(origins === undefined ? {} : { browserOrigins: origins }),
      ...(humanCheck === undefined ? {} : { humanCheck }),
      tools: [],
      async createSession(context) {
        seen.push(context);
        return { async healthcheck() {}, async close() {} };
      },
    });
  }
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ReturnType<typeof createLogger>;
  const open = (adapter: Adapter<AdapterSession>, browsers?: BrowserPool) =>
    ModuleRuntime.open(adapter, {}, undefined, new RateLimiter(600), logger, browsers === undefined ? {} : { browsers });

  it("hands the browser only to a connector that declared origins, when one is available", async () => {
    const seen: AdapterContext[] = [];
    const fake = fakePlaywright();
    const declared = await open(adapterWith([SHOP], seen), pool(fake.pw));
    const undeclared = await open(adapterWith(undefined, seen), pool(fake.pw));

    expect(seen[0]?.browser).toBeDefined();
    expect(seen[1]?.browser).toBeUndefined();
    await declared.close();
    await undeclared.close();
  });

  it("leaves it out when no browser is available", async () => {
    const seen: AdapterContext[] = [];
    const none = new BrowserPool({}, async () => Promise.reject(new Error("no playwright")));
    const runtime = await open(adapterWith([SHOP], seen), none);

    expect(seen[0]?.browser).toBeUndefined();
    await runtime.close();
  });

  it("refuses a malformed browserOrigins before any session opens", async () => {
    const seen: AdapterContext[] = [];

    await expect(open(adapterWith([], seen))).rejects.toThrow(/browserOrigins is empty/);
    expect(seen).toEqual([]);
  });

  it("runs a connector that declared a human check in the browser's default context", async () => {
    const fake = fakePlaywright();
    const seen: AdapterContext[] = [];
    const browsers = pool(fake.pw, { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:9223" });
    const runtime = await open(adapterWith([SHOP], seen, { url: `${SHOP}/challenge`, cookie: "cf_clearance" }), browsers);
    await seen[0]?.browser?.open(`${SHOP}/`);

    expect(fake.defaultContext.newPage).toHaveBeenCalledTimes(1);
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    await runtime.close();
    await browsers.close();
  });

  it("refuses a human check that is not on a declared origin, or has no browserOrigins, before any session opens", async () => {
    const seen: AdapterContext[] = [];

    await expect(open(adapterWith([SHOP], seen, { url: "https://other.test/c", cookie: "cf_clearance" }))).rejects.toThrow(/not one of the declared/);
    await expect(open(adapterWith(undefined, seen, { url: `${SHOP}/c`, cookie: "cf_clearance" }))).rejects.toThrow(/needs browserOrigins/);
    expect(seen).toEqual([]);
  });

  it("refuses a human check on a connector that also has credentials, before any session opens", async () => {
    const seen: AdapterContext[] = [];
    const adapter = defineAdapter<AdapterSession>({
      ...adapterWith([SHOP], seen, { url: `${SHOP}/c`, cookie: "cf_clearance" }),
      credentials: { fields: [{ name: "token", label: "Token", secret: true }] },
    } as never);

    await expect(open(adapter)).rejects.toThrow(/credentials or a browserLogin/);
    expect(seen).toEqual([]);
  });

  it("gives two named accounts of one connector, sharing one pool, separate browser contexts", async () => {
    const fake = fakePlaywright();
    const seen: AdapterContext[] = [];
    const shared = pool(fake.pw);
    const first = await ModuleRuntime.open(adapterWith([SHOP], seen), {}, undefined, new RateLimiter(600), logger, { browsers: shared, account: "first" });
    const second = await ModuleRuntime.open(adapterWith([SHOP], seen), {}, undefined, new RateLimiter(600), logger, { browsers: shared, account: "second" });
    await seen[0]?.browser?.open(`${SHOP}/`);
    await seen[1]?.browser?.open(`${SHOP}/`);

    expect(fake.browser.newContext).toHaveBeenCalledTimes(2);
    expect(fake.contexts[0]?.pages).toHaveLength(1);
    expect(fake.contexts[1]?.pages).toHaveLength(1);
    await first.close();
    await second.close();
    await shared.close();
  });

  it("closes the browser it owns when the runtime closes, and leaves a shared one alone", async () => {
    const fake = fakePlaywright();
    const seen: AdapterContext[] = [];
    const shared = pool(fake.pw);
    const runtime = await open(adapterWith([SHOP], seen), shared);
    await seen[0]?.browser?.open(`${SHOP}/`);
    await runtime.close();
    expect(fake.browser.close).not.toHaveBeenCalled();
    await shared.close();
    expect(fake.browser.close).toHaveBeenCalled();
  });
  describe("the pool a runtime creates for itself", () => {
    it("reads the host environment, not the scoped credential env it was opened with", async () => {
      vi.stubEnv("PONTIX_LOGIN_CDP_URL", "http://127.0.0.1:9223");
      const fake = fakePlaywright();
      mocked.connectOverCDP.mockImplementation(fake.connectOverCDP);
      const seen: AdapterContext[] = [];
      try {
        // `open` hands the runtime an empty scoped env, as a module's credentials are.
        const runtime = await open(adapterWith([SHOP], seen));
        await seen[0]?.browser?.open(`${SHOP}/`);
        // Only the host env carries the CDP endpoint; the scoped one would have launched.
        expect(mocked.connectOverCDP).toHaveBeenCalledWith("http://127.0.0.1:9223");
        expect(mocked.launch).not.toHaveBeenCalled();
        await runtime.close();
      } finally {
        vi.unstubAllEnvs();
        mocked.connectOverCDP.mockReset();
      }
    });

    // The runtime builds this pool with the real Playwright loader, so the
    // proof is on `close`: it must be called for an owned pool, never a shared one.
    const closed = () => vi.spyOn(BrowserPool.prototype, "close").mockResolvedValue(undefined);

    it("is closed when the runtime closes", async () => {
      const close = closed();
      try {
        const runtime = await open(adapterWith([SHOP], []));
        expect(close).not.toHaveBeenCalled();
        await runtime.close();
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        close.mockRestore();
      }
    });

    it("is closed when the runtime is retired with no call running", async () => {
      const close = closed();
      try {
        const runtime = await open(adapterWith([SHOP], []));
        await runtime.retire();
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        close.mockRestore();
      }
    });

    it("is not created for a connector that declared no origins", async () => {
      const close = closed();
      try {
        const runtime = await open(adapterWith(undefined, []));
        await runtime.close();
        expect(close).not.toHaveBeenCalled();
      } finally {
        close.mockRestore();
      }
    });

    it("leaves a shared pool open on retire", async () => {
      const fake = fakePlaywright();
      const shared = pool(fake.pw);
      const seen: AdapterContext[] = [];
      const runtime = await open(adapterWith([SHOP], seen), shared);
      await seen[0]?.browser?.open(`${SHOP}/`);
      await runtime.retire();
      expect(fake.browser.close).not.toHaveBeenCalled();
      await shared.close();
    });
  });
});

describe("the server's browser", () => {
  const adapterFor = (id: string, origins: readonly string[] | undefined, seen: AdapterContext[]): Adapter<AdapterSession> =>
    defineAdapter<AdapterSession>({
      id,
      displayName: id,
      homepage: SHOP,
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      ...(origins === undefined ? {} : { browserOrigins: origins }),
      tools: [],
      async createSession(context) {
        seen.push(context);
        return { async healthcheck() {}, async close() {} };
      },
    });

  it("is one pool from the host environment, shared by every module with browserOrigins", async () => {
    const hosted = vi.spyOn(BrowserPool.prototype, "host");
    const closed = vi.spyOn(BrowserPool.prototype, "close");
    const seen: AdapterContext[] = [];
    // The CDP address is in the host env only: no module declares it, so a
    // module's scoped env never holds it.
    const started = await startModules(
      [adapterFor("one", [SHOP], seen), adapterFor("two", [SHOP], seen), adapterFor("three", undefined, seen)],
      { env: { PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:9223" }, enabled: ["one", "two", "three"] },
    );
    try {
      expect(seen.filter((context) => context.browser !== undefined)).toHaveLength(2);
      expect(seen).toHaveLength(3);
      expect(hosted).toHaveBeenCalledTimes(2);
      expect(hosted.mock.contexts[0]).toBe(hosted.mock.contexts[1]);
    } finally {
      await started.close();
      expect(closed.mock.contexts).toEqual([hosted.mock.contexts[0]]);
      hosted.mockRestore();
      closed.mockRestore();
    }
  });
});
