import { PontixError, type BrowserAuthSpec } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_FETCH_MAX_BYTES, BrowserPool, SIGNED_OUT_MEMORY_MS, TOKEN_ABSENT_TIMEOUT_MS, TOKEN_RENEW_TIMEOUT_MS, TOKEN_SETTLE_MS, type PwModule } from "./browser.js";

const APP = "https://app.example.test";
const API = "https://api.example.test";
const OTHER = "https://other.example.test";
const ORIGINS = [APP, API, OTHER];
const KEY = "session-store";
const TOKEN = "tok-SECRET-123";
const NEW_TOKEN = "tok-RENEWED-456";

const SPEC: BrowserAuthSpec = {
  origin: APP,
  storage: "localStorage",
  key: KEY,
  jsonPath: "accessToken",
  expiresPath: "expires_at",
  scheme: "Bearer",
  hosts: [API],
};

const stored = (token: string, expiresAtSeconds: number) => JSON.stringify({ accessToken: token, expires_at: expiresAtSeconds });
const inFuture = () => Math.floor(Date.now() / 1000) + 300;
const inPast = () => Math.floor(Date.now() / 1000) - 10;

interface Seen {
  readonly target: string;
  readonly init: RequestInit;
}

/**
 * A page whose `evaluate` really runs the host's fixed in-page functions, with
 * `localStorage` and `fetch` stubbed as globals: what reaches the "site" is
 * what the host would send from the browser.
 */
function setup(options: {
  storage?: Record<string, string>;
  /** What a reload does to the storage, as the site's own renewal would. */
  onReload?: (storage: Map<string, string>, moveTo: (url: string) => void) => void;
  respond?: (
    seen: Seen,
    count: number,
  ) => { status: number; body?: string | Uint8Array; contentType?: string; contentLength?: string; chunks?: Uint8Array[] };
  pageUrl?: string;
  /** Pages the owner already has open in the window, besides the one the host opens. */
  otherPages?: Array<{ url: () => string; isClosed?: () => boolean } & Record<string, unknown>>;
}) {
  const storage = new Map(Object.entries(options.storage ?? {}));
  const sessionStore = new Map<string, string>();
  const seen: Seen[] = [];
  const streams: Array<{ cancelled: boolean; read: boolean }> = [];
  let url = options.pageUrl ?? `${APP}/`;
  const reload = vi.fn(async () => options.onReload?.(storage, (to) => void (url = to)));
  const reads = { count: 0 };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      reads.count += 1;
      return storage.get(key) ?? null;
    },
  });
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => sessionStore.get(key) ?? null });
  vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
    seen.push({ target, init });
    const answer = options.respond?.({ target, init }, seen.length) ?? { status: 200, body: "{}" };
    const bytes = typeof answer.body === "string" || answer.body === undefined ? new TextEncoder().encode(answer.body ?? "{}") : answer.body;
    const streamed = { cancelled: false, read: false };
    streams.push(streamed);
    return {
      status: answer.status,
      headers: { get: (name: string) => (name === "content-length" ? (answer.contentLength ?? null) : (answer.contentType ?? "application/json")) },
      ...(answer.chunks === undefined
        ? {}
        : {
            body: {
              getReader: () => {
                const queue = [...answer.chunks!];
                return {
                  read: async () => {
                    streamed.read = true;
                    const value = queue.shift();
                    return value === undefined ? { done: true, value: undefined } : { done: false, value };
                  },
                  cancel: async () => void (streamed.cancelled = true),
                };
              },
              cancel: async () => void (streamed.cancelled = true),
            },
          }),
      text: async () => new TextDecoder().decode(bytes),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  });
  const page = {
    on: vi.fn(),
    goto: vi.fn(async () => undefined),
    reload,
    url: () => url,
    waitForLoadState: vi.fn(async () => undefined),
    evaluate: vi.fn(async (fn: (arg: unknown) => unknown, arg: unknown) => await fn(arg)),
    close: vi.fn(async () => undefined),
  };
  const opened = { value: false };
  const context = { close: vi.fn(async () => undefined), newPage: vi.fn(async () => { opened.value = true; return page; }), pages: vi.fn(() => [...(opened.value ? [page] : []), ...(options.otherPages ?? [])]) };
  const browser = {
    contexts: vi.fn(() => [context]),
    newContext: vi.fn(async () => context),
    newPage: vi.fn(),
    on: vi.fn(),
    isConnected: vi.fn(() => true),
    close: vi.fn(async () => undefined),
  };
  const pw = { chromium: { launch: vi.fn(async () => browser), connectOverCDP: vi.fn(async () => browser) } } as unknown as PwModule;
  return { context, pool: new BrowserPool({ PONTIX_LOGIN_CDP_URL: "http://127.0.0.1:9223" }, async () => pw), pw, browser, storage, sessionStore, seen, reload, page, reads, streams };
}

async function openKeeping(fake: ReturnType<typeof setup>) {
  return await fake.pool.host("shop", ORIGINS, undefined, { auth: SPEC, keepSignedOutPage: true }).open(`${APP}/`);
}

async function open(fake: ReturnType<typeof setup>, spec: BrowserAuthSpec = SPEC) {
  return await fake.pool.host("shop", ORIGINS, undefined, { auth: spec }).open(`${APP}/`);
}

const authorization = (seen: Seen) => (seen.init.headers as Record<string, string>)["authorization"];

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a declared browser token", () => {
  it("opens its pages in the browser's default context, where the owner signed in", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
    await open(fake);
    expect(fake.browser.contexts).toHaveBeenCalled();
    expect(fake.browser.newContext).not.toHaveBeenCalled();
    expect(fake.page.goto).toHaveBeenCalled();
  });

  it("is refused on a locally started Chrome, which has no window the owner signed in to", async () => {
    const fake = setup({});
    const local = new BrowserPool({}, async () => fake.pw);
    await expect(local.host("shop", ORIGINS, undefined, { auth: SPEC }).open(`${APP}/`)).rejects.toMatchObject({ code: "not_supported" });
    expect((fake.pw as unknown as { chromium: { launch: ReturnType<typeof vi.fn> } }).chromium.launch).not.toHaveBeenCalled();
  });

  it("signs a fetch to a declared host from a page of the declared origin", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
    const page = await open(fake);
    await page.fetch(`${API}/v1/lines`, { headers: { "x-brand": "shop" } });

    expect(authorization(fake.seen[0]!)).toBe(`Bearer ${TOKEN}`);
    expect(fake.seen[0]?.init.headers).toMatchObject({ "x-brand": "shop" });
    // The API is another origin: asked with CORS and no cookies, as the site's own app does.
    expect(fake.seen[0]?.init).toMatchObject({ mode: "cors", credentials: "omit" });
    expect(fake.reload).not.toHaveBeenCalled();
  });

  it("sends the raw token when no scheme is declared, from sessionStorage's own area", async () => {
    const fake = setup({});
    fake.sessionStore.set(KEY, TOKEN);
    const page = await open(fake, { origin: APP, storage: "sessionStorage", key: KEY, hosts: [API] });
    await page.fetch(`${API}/v1/lines`);
    expect(authorization(fake.seen[0]!)).toBe(TOKEN);
  });

  it("replaces an authorization header the adapter passed, whatever its case", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
    const page = await open(fake);
    await page.fetch(`${API}/v1/lines`, { headers: { Authorization: "Bearer from-adapter" } });
    const headers = fake.seen[0]?.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(Object.keys(headers)).toEqual(["authorization"]);
  });

  it("does not sign a fetch to a declared origin that is not one of the hosts, nor a same-origin path", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
    const page = await open(fake);
    await page.fetch(`${OTHER}/v1/x`);
    await page.fetch("/local/path");
    expect(fake.seen.map(authorization)).toEqual([undefined, undefined]);
  });

  it("does not sign when the page is on another declared origin than `origin`", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, pageUrl: `${OTHER}/` });
    const page = await fake.pool.host("shop", ORIGINS, undefined, { auth: SPEC }).open(`${OTHER}/`);
    await page.fetch(`${API}/v1/lines`);
    expect(authorization(fake.seen[0]!)).toBeUndefined();
    expect(fake.reload).not.toHaveBeenCalled();
  });

  it("refuses a declaration whose host is not a browser origin", async () => {
    const fake = setup({});
    expect(() => fake.pool.host("shop", [APP], undefined, { auth: SPEC })).toThrow(/browserOrigins/);
  });

  it("reloads once and waits for the renewed token when the stored one has expired", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inPast()) },
      onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture())),
    });
    const page = await open(fake);
    const result = await page.fetch(`${API}/v1/lines`);

    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen).toHaveLength(1);
    expect(authorization(fake.seen[0]!)).toBe(`Bearer ${NEW_TOKEN}`);
    expect(result.status).toBe(200);
  });

  it("reloads once and retries once on a 401, and returns a second 401 as it is", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inFuture()) },
      onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture() + 60)),
      respond: ({ init }) => ((init.headers as Record<string, string>)["authorization"] === `Bearer ${NEW_TOKEN}` ? { status: 200 } : { status: 401 }),
    });
    const page = await open(fake);
    expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen.map(authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);

    const refused = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, respond: () => ({ status: 401 }) });
    vi.useFakeTimers();
    const again = await open(refused);
    const second = again.fetch(`${API}/v1/lines`);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    expect((await second).status).toBe(401);
    expect(refused.reload).toHaveBeenCalledTimes(1);
    expect(refused.seen).toHaveLength(2);
  });

  it("does not reload again after a renewal that was just made for an expired token, even on a 401", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inPast()) },
      onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture())),
      respond: () => ({ status: 401 }),
    });
    const page = await open(fake);
    expect((await page.fetch(`${API}/v1/lines`)).status).toBe(401);
    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen).toHaveLength(1);
  });

  it("asks the owner to sign in when no token is stored, after one reload", async () => {
    const fake = setup({});
    vi.useFakeTimers();
    const page = await open(fake);
    const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    const error = await failure;

    expect(error).toBeInstanceOf(PontixError);
    expect(error).toMatchObject({ code: "auth_required" });
    expect((error as Error).message).toContain(APP);
    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen).toHaveLength(0);
  });

  it("gives up sooner when the site holds no token at all than when it holds an expired one", async () => {
    expect(TOKEN_ABSENT_TIMEOUT_MS).toBeLessThan(TOKEN_RENEW_TIMEOUT_MS);
    const fake = setup({});
    vi.useFakeTimers();
    const page = await openKeeping(fake);
    let settled = false;
    const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error).finally(() => void (settled = true));
    await vi.advanceTimersByTimeAsync(TOKEN_ABSENT_TIMEOUT_MS + 500);
    expect(settled).toBe(true);
    await expect(failure).resolves.toMatchObject({ code: "auth_required" });
  });

  it("keeps the full renewal window for a running server's page, which is not a connection test", async () => {
    const fake = setup({ onReload: (storage) => setTimeout(() => storage.set(KEY, stored(NEW_TOKEN, inFuture())), TOKEN_ABSENT_TIMEOUT_MS + 3000) });
    vi.useFakeTimers();
    const page = await open(fake);
    const result = page.fetch(`${API}/v1/lines`);
    await vi.advanceTimersByTimeAsync(TOKEN_ABSENT_TIMEOUT_MS + 4000);
    expect((await result).status).toBe(200);
    expect(authorization(fake.seen[0]!)).toBe(`Bearer ${NEW_TOKEN}`);
  });

  it("still picks up a token the site writes a moment after loading", async () => {
    const fake = setup({ onReload: (storage) => setTimeout(() => storage.set(KEY, stored(NEW_TOKEN, inFuture())), 1500) });
    vi.useFakeTimers();
    const page = await openKeeping(fake);
    const result = page.fetch(`${API}/v1/lines`);
    await vi.advanceTimersByTimeAsync(TOKEN_ABSENT_TIMEOUT_MS);
    expect((await result).status).toBe(200);
    expect(authorization(fake.seen[0]!)).toBe(`Bearer ${NEW_TOKEN}`);
  });

  describe("a connection test with the sign-in page already open", () => {
    /** The owner's own tab on the site's sign-in page, listed in the window but never opened by the host. */
    function ownerTab(url = `${APP}/login`) {
      return {
        url: () => url,
        isClosed: () => false,
        goto: vi.fn(async () => undefined),
        reload: vi.fn(async () => undefined),
        close: vi.fn(async () => undefined),
        bringToFront: vi.fn(async () => undefined),
        waitForLoadState: vi.fn(async () => undefined),
        evaluate: vi.fn(async (fn: (arg: unknown) => unknown, arg: unknown) => await fn(arg)),
      };
    }
    const untouched = (tab: ReturnType<typeof ownerTab>) => {
      expect(tab.goto).not.toHaveBeenCalled();
      expect(tab.reload).not.toHaveBeenCalled();
      expect(tab.close).not.toHaveBeenCalled();
      expect(tab.bringToFront).not.toHaveBeenCalled();
    };

    it("opens no page, and reports a missing token at once without touching the tab", async () => {
      const tab = ownerTab();
      const fake = setup({ otherPages: [tab] });
      const page = await openKeeping(fake);
      // Real timers: it must answer without waiting out any renewal window.
      await expect(page.fetch(`${API}/v1/lines`)).rejects.toMatchObject({ code: "auth_required" });
      await page.close();
      expect(fake.context.newPage).not.toHaveBeenCalled();
      expect(fake.page.goto).not.toHaveBeenCalled();
      untouched(tab);
    });

    describe("when the owner's tab has moved to the site's sign-in host", () => {
      const AUTH_HOST = "https://auth.example.test";
      const withSignIn: BrowserAuthSpec = { ...SPEC, signInOrigins: [AUTH_HOST] };

      it("reads the session on a page of its own and closes it: signed in, the check passes and leaves only the owner's tab", async () => {
        const tab = ownerTab(`${AUTH_HOST}/oauth/authorize?state=x`);
        const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, otherPages: [tab] });
        const page = await fake.pool.host("shop", ORIGINS, undefined, { auth: withSignIn, keepSignedOutPage: true }).open(`${APP}/`);
        expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
        await page.close();
        expect(fake.context.newPage).toHaveBeenCalledTimes(1);
        expect(fake.page.close).toHaveBeenCalledTimes(1);
        untouched(tab);
      });

      it("answers auth_required when signed out, and still closes its page", async () => {
        const tab = ownerTab(`${AUTH_HOST}/oauth/authorize?state=x`);
        const fake = setup({ otherPages: [tab] });
        const page = await fake.pool.host("shop", ORIGINS, undefined, { auth: withSignIn, keepSignedOutPage: true }).open(`${APP}/`);
        await expect(page.fetch(`${API}/v1/lines`)).rejects.toMatchObject({ code: "auth_required" });
        await page.close();
        expect(fake.page.close).toHaveBeenCalledTimes(1);
        untouched(tab);
      });

      it("leaves a server host (not a connection test) as it was: its own page, closed with it", async () => {
        const tab = ownerTab(`${AUTH_HOST}/oauth/authorize`);
        const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, otherPages: [tab] });
        const page = await fake.pool.host("shop", ORIGINS, undefined, { auth: withSignIn }).open(`${APP}/`);
        expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
        await page.close();
        expect(fake.page.close).toHaveBeenCalledTimes(1);
      });

      it("opens its own page when the sign-in host is not declared", async () => {
        const tab = ownerTab(`${AUTH_HOST}/oauth/authorize`);
        const fake = setup({ otherPages: [tab] });
        await openKeeping(fake);
        expect(fake.context.newPage).toHaveBeenCalledTimes(1);
      });

      it("prefers the page on the auth origin when there is one", async () => {
        const signIn = ownerTab(`${AUTH_HOST}/oauth/authorize`);
        const app = ownerTab(`${APP}/login`);
        const fake = setup({ otherPages: [signIn, app] });
        const page = await fake.pool.host("shop", ORIGINS, undefined, { auth: withSignIn, keepSignedOutPage: true }).open(`${APP}/`);
        await expect(page.fetch(`${API}/v1/lines`)).rejects.toMatchObject({ code: "auth_required" });
        expect(fake.context.newPage).not.toHaveBeenCalled();
      });
    });

    it("signs the fetch with a token the tab holds, still without touching it", async () => {
      const tab = ownerTab();
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, otherPages: [tab] });
      const page = await openKeeping(fake);
      expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
      await page.close();
      expect(authorization(fake.seen[0]!)).toBe(`Bearer ${TOKEN}`);
      expect(fake.context.newPage).not.toHaveBeenCalled();
      untouched(tab);
    });

    it("renews an expired token on a temporary page of its own, never on the owner's tab, and closes it after a pass", async () => {
      const tab = ownerTab();
      const fake = setup({
        storage: { [KEY]: stored(TOKEN, inPast()) },
        otherPages: [tab],
        onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture())),
      });
      const page = await openKeeping(fake);
      expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
      await page.close();
      expect(authorization(fake.seen[0]!)).toBe(`Bearer ${NEW_TOKEN}`);
      expect(fake.context.newPage).toHaveBeenCalledTimes(1);
      expect(fake.reload).toHaveBeenCalledTimes(1);
      expect(fake.page.close).toHaveBeenCalledTimes(1);
      untouched(tab);
    });

    it("shares one temporary page between fetches that start together, and closes it", async () => {
      const tab = ownerTab();
      const fake = setup({
        storage: { [KEY]: stored(TOKEN, inPast()) },
        otherPages: [tab],
        onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture())),
      });
      const page = await openKeeping(fake);
      const answers = await Promise.all([page.fetch(`${API}/v1/lines`), page.fetch(`${API}/v1/lines`)]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      await page.close();
      expect(fake.context.newPage).toHaveBeenCalledTimes(1);
      expect(fake.page.close).toHaveBeenCalledTimes(1);
      untouched(tab);
    });

    it("closes the temporary page too when the site never renews the token, so only the owner's tab remains", async () => {
      const tab = ownerTab();
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inPast()) }, otherPages: [tab] });
      vi.useFakeTimers();
      const page = await openKeeping(fake);
      const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
      await expect(failure).resolves.toMatchObject({ code: "auth_required" });
      await page.close();
      expect(fake.context.newPage).toHaveBeenCalledTimes(1);
      expect(fake.page.close).toHaveBeenCalledTimes(1);
      untouched(tab);
    });

    it("opens no temporary page when the tab's token is usable or missing", async () => {
      const tab = ownerTab();
      const usable = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, otherPages: [tab] });
      await (await openKeeping(usable)).fetch(`${API}/v1/lines`);
      const missing = setup({ otherPages: [tab] });
      await expect((await openKeeping(missing)).fetch(`${API}/v1/lines`)).rejects.toMatchObject({ code: "auth_required" });
      expect(usable.context.newPage).not.toHaveBeenCalled();
      expect(missing.context.newPage).not.toHaveBeenCalled();
    });

    it("ignores a closed tab and a tab on another site, and opens its own", async () => {
      const fake = setup({ otherPages: [ownerTab(`${OTHER}/`), { ...ownerTab(), isClosed: () => true }] });
      await openKeeping(fake);
      expect(fake.context.newPage).toHaveBeenCalledTimes(1);
    });

    it("leaves exactly one page on the origin after two signed-out tests in a row", async () => {
      // One shared window across both tests, as the real browser is: what the first leaves open the second finds.
      const windowPages: Array<{ url: () => string; isClosed: () => boolean } & Record<string, unknown>> = [];
      let opened = 0;
      const run = async () => {
        const fake = setup({ otherPages: windowPages });
        fake.context.newPage.mockImplementation(async () => {
          opened += 1;
          const created = { ...fake.page, isClosed: () => false };
          fake.page.close.mockImplementation(async () => void windowPages.splice(windowPages.indexOf(created), 1));
          windowPages.push(created);
          return created;
        });
        // The window lists only what it holds: the fake's own page is not listed twice.
        fake.context.pages.mockImplementation(() => [...windowPages]);
        vi.useFakeTimers();
        const page = await openKeeping(fake);
        const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
        await expect(failure).resolves.toMatchObject({ code: "auth_required" });
        await page.close();
        await fake.pool.close();
        vi.useRealTimers();
      };
      await run();
      await run();
      expect(opened).toBe(1);
      expect(windowPages).toHaveLength(1);
    });

    it("still closes the page it opened itself when the check passes", async () => {
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
      const page = await openKeeping(fake);
      await page.fetch(`${API}/v1/lines`);
      await page.close();
      expect(fake.context.newPage).toHaveBeenCalledTimes(1);
      expect(fake.page.close).toHaveBeenCalledTimes(1);
    });
  });

  describe("keeping the page of a signed-out test", () => {
    async function signedOut(fake: ReturnType<typeof setup>, keep = true) {
      vi.useFakeTimers();
      const page = keep ? await openKeeping(fake) : await open(fake);
      const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
      await expect(failure).resolves.toMatchObject({ code: "auth_required" });
      await page.close();
    }

    it("leaves the page open when asked and the owner is signed out, so the sign-in focuses it", async () => {
      const fake = setup({});
      await signedOut(fake);
      expect(fake.page.close).not.toHaveBeenCalled();
    });

    it("survives the pool closing, which the check does right after: the default window is not the pool's to close", async () => {
      const fake = setup({});
      await signedOut(fake);
      await fake.pool.close();
      expect(fake.page.close).not.toHaveBeenCalled();
      // Nothing of the owner's window is closed: the pool only disconnects from the browser.
      expect(fake.context.close).not.toHaveBeenCalled();
      expect(fake.browser.close).toHaveBeenCalledTimes(1);
    });

    it("leaves no page behind when the check passes, pool closed or not", async () => {
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
      const page = await openKeeping(fake);
      await page.fetch(`${API}/v1/lines`);
      await page.close();
      await fake.pool.close();
      expect(fake.page.close).toHaveBeenCalledTimes(1);
    });

    it("closes it as usual when not asked, which is what a running server does", async () => {
      const fake = setup({});
      await signedOut(fake, false);
      expect(fake.page.close).toHaveBeenCalledTimes(1);
    });

    it("closes it when the check passed, so a good test leaves no tab behind", async () => {
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
      const page = await openKeeping(fake);
      await page.fetch(`${API}/v1/lines`);
      await page.close();
      expect(fake.page.close).toHaveBeenCalledTimes(1);
    });

    it("closes it when the owner's page appeared on the origin meanwhile, which is the one to focus", async () => {
      const others: Array<{ url: () => string }> = [];
      const fake = setup({ otherPages: others });
      vi.useFakeTimers();
      const page = await openKeeping(fake);
      others.push({ url: () => `${APP}/login` });
      const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
      await failure;
      await page.close();
      expect(fake.page.close).toHaveBeenCalledTimes(1);
    });

    it("does not count a closed page of the owner's", async () => {
      const fake = setup({ otherPages: [{ url: () => `${APP}/login`, isClosed: () => true }] });
      await signedOut(fake);
      expect(fake.page.close).not.toHaveBeenCalled();
    });
  });

  it("asks the owner to sign in when the site never renews an expired token", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inPast()) } });
    vi.useFakeTimers();
    const page = await open(fake);
    const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    await expect(failure).resolves.toMatchObject({ code: "auth_required" });
    expect(fake.seen).toHaveLength(0);
  });

  it("gives the site a short window to replace a still-valid token after a 401, then retries with the same one", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, respond: (_seen, count) => ({ status: count === 1 ? 401 : 200 }) });
    vi.useFakeTimers();
    const page = await open(fake);
    const result = page.fetch(`${API}/v1/lines`);
    // Well under the full renewal deadline.
    await vi.advanceTimersByTimeAsync(TOKEN_SETTLE_MS + 500);
    expect((await result).status).toBe(200);
    expect(TOKEN_SETTLE_MS).toBeLessThan(TOKEN_RENEW_TIMEOUT_MS);
    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen.map(authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });

  it("retries as soon as the site replaces the token inside that window", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inFuture()) },
      respond: ({ init }) => ((init.headers as Record<string, string>)["authorization"] === `Bearer ${NEW_TOKEN}` ? { status: 200 } : { status: 401 }),
    });
    vi.useFakeTimers();
    const page = await open(fake);
    const result = page.fetch(`${API}/v1/lines`);
    await vi.advanceTimersByTimeAsync(600);
    fake.storage.set(KEY, stored(NEW_TOKEN, inFuture() + 60));
    await vi.advanceTimersByTimeAsync(300);
    expect((await result).status).toBe(200);
    expect(fake.seen.map(authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`]);
  });

  it("shares one renewal between parallel fetches that are both refused", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inFuture()) },
      onReload: (storage) => storage.set(KEY, stored(NEW_TOKEN, inFuture() + 60)),
      respond: ({ init }) => ((init.headers as Record<string, string>)["authorization"] === `Bearer ${NEW_TOKEN}` ? { status: 200 } : { status: 401 }),
    });
    const page = await open(fake);
    const results = await Promise.all([page.fetch(`${API}/v1/a`), page.fetch(`${API}/v1/b`), page.fetch(`${API}/v1/c`)]);

    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    expect(fake.reload).toHaveBeenCalledTimes(1);
  });

  it("makes a fetch that starts during a renewal wait for it, and sign with the fresh token", async () => {
    let release: () => void = () => undefined;
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inPast()) },
      respond: () => ({ status: 200 }),
    });
    fake.reload.mockImplementation(
      async () =>
        await new Promise<void>((resolve) => {
          release = () => {
            fake.storage.set(KEY, stored(NEW_TOKEN, inFuture()));
            resolve();
          };
        }),
    );
    const page = await open(fake);
    const first = page.fetch(`${API}/v1/a`);
    await vi.waitFor(() => expect(fake.reload).toHaveBeenCalledTimes(1));
    const second = page.fetch(`${API}/v1/b`);
    release();
    await Promise.all([first, second]);

    expect(fake.reload).toHaveBeenCalledTimes(1);
    expect(fake.seen.map(authorization)).toEqual([`Bearer ${NEW_TOKEN}`, `Bearer ${NEW_TOKEN}`]);
  });

  it("polls without reading storage while the reloaded page is off the declared origin, and fails only at the deadline", async () => {
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inPast()) },
      onReload: (_storage, moveTo) => moveTo(`${OTHER}/login`),
    });
    vi.useFakeTimers();
    const page = await open(fake);
    const readsBefore = fake.reads.count;
    const failure = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    await expect(failure).resolves.toMatchObject({ code: "auth_required" });
    // One read to find the token expired, none after the reload moved the page.
    expect(fake.reads.count - readsBefore).toBe(1);
    expect(fake.seen).toHaveLength(0);
  });

  it("waits out a silent renewal that passes through another page and comes back with a new token", async () => {
    let moveBack: (url: string) => void = () => undefined;
    const fake = setup({
      storage: { [KEY]: stored(TOKEN, inPast()) },
      onReload: (_storage, moveTo) => {
        moveTo("https://login.example.test/hop");
        moveBack = moveTo;
      },
    });
    vi.useFakeTimers();
    const page = await open(fake);
    const result = page.fetch(`${API}/v1/lines`);
    await vi.advanceTimersByTimeAsync(2000);
    fake.storage.set(KEY, stored(NEW_TOKEN, inFuture()));
    moveBack(`${APP}/`);
    await vi.advanceTimersByTimeAsync(500);
    expect((await result).status).toBe(200);
    expect(authorization(fake.seen[0]!)).toBe(`Bearer ${NEW_TOKEN}`);
  });

  it("hands every fetch waiting on a renewal that fails the same error, with one reload", async () => {
    const fake = setup({});
    vi.useFakeTimers();
    const page = await open(fake);
    const first = page.fetch(`${API}/v1/a`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    const second = page.fetch(`${API}/v1/b`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toMatchObject({ code: "auth_required" });
    expect(b).toBe(a);
    expect(fake.reload).toHaveBeenCalledTimes(1);
  });

  it("remembers a signed-out outcome for a minute, so the next call fails at once, and forgets it for a fresh token or a reopened page", async () => {
    const fake = setup({});
    vi.useFakeTimers();
    const page = await open(fake);
    const first = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    await expect(first).resolves.toMatchObject({ code: "auth_required" });
    expect(fake.reload).toHaveBeenCalledTimes(1);

    // Fails now, with no reload and no wait (no timer is advanced).
    await expect(page.fetch(`${API}/v1/lines`)).rejects.toMatchObject({ code: "auth_required" });
    expect(fake.reload).toHaveBeenCalledTimes(1);

    // The owner signs in: a token that appears is used without any reload.
    fake.storage.set(KEY, stored(TOKEN, inFuture()));
    expect((await page.fetch(`${API}/v1/lines`)).status).toBe(200);
    expect(fake.reload).toHaveBeenCalledTimes(1);
    fake.storage.delete(KEY);

    // A page opened afresh has no memory of it...
    const reopened = await open(fake);
    const again = reopened.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    await expect(again).resolves.toMatchObject({ code: "auth_required" });
    expect(fake.reload).toHaveBeenCalledTimes(2);

    // ...and the memory is not forever.
    await vi.advanceTimersByTimeAsync(SIGNED_OUT_MEMORY_MS + 1000);
    const later = page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
    await later;
    expect(fake.reload).toHaveBeenCalledTimes(3);
  });

  it("never puts the token in a result, an error or a log", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }
    const writes = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      logged.push(String(chunk));
      return true;
    });
    try {
      const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) }, respond: () => ({ status: 200, body: "ok" }) });
      const page = await open(fake);
      const ok = await page.fetch(`${API}/v1/lines`);
      expect(JSON.stringify(ok)).not.toContain(TOKEN);

      // Then the browser's own error text echoes the header it was given.
      fake.page.evaluate.mockImplementationOnce(async () => stored(TOKEN, inFuture()));
      fake.page.evaluate.mockImplementationOnce(async () => {
        throw new Error(`net::ERR_FAILED while sending Bearer ${TOKEN}`);
      });
      const failure = await page.fetch(`${API}/v1/lines`).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(String((failure as Error).message)).not.toContain(TOKEN);

      const signedOut = setup({});
      vi.useFakeTimers();
      const bare = await open(signedOut);
      const refused = bare.fetch(`${API}/v1/x`).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(TOKEN_RENEW_TIMEOUT_MS + 1000);
      expect(String(((await refused) as Error).message)).not.toContain(TOKEN);
    } finally {
      writes.mockRestore();
      vi.restoreAllMocks();
    }
    expect(logged.join("\n")).not.toContain(TOKEN);
  });
});

describe("a base64 page fetch", () => {
  it("returns the exact bytes of a binary body, with empty text", async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_v, i) => i);
    const fake = setup({ respond: () => ({ status: 200, body: bytes, contentType: "application/pdf" }) });
    const page = await open(fake);
    const result = await page.fetch("/doc.pdf", { responseType: "base64" });

    expect(result.text).toBe("");
    expect(result.contentType).toBe("application/pdf");
    expect(new Uint8Array(Buffer.from(result.base64 ?? "", "base64"))).toEqual(bytes);
  });

  it("encodes a body larger than one encoding slice", async () => {
    const bytes = new Uint8Array(100_000).map((_v, i) => (i * 7) % 256);
    const fake = setup({ respond: () => ({ status: 200, body: bytes }) });
    const page = await open(fake);
    const result = await page.fetch("/big", { responseType: "base64" });
    expect(Buffer.from(result.base64 ?? "", "base64").equals(Buffer.from(bytes))).toBe(true);
  });

  it("leaves base64 out of a text fetch", async () => {
    const fake = setup({ respond: () => ({ status: 200, body: "hello" }) });
    const page = await open(fake);
    const result = await page.fetch("/t");
    expect(result).toEqual({ status: 200, contentType: "application/json", text: "hello" });
  });

  it("refuses a body over the limit instead of returning it", async () => {
    const fake = setup({ respond: () => ({ status: 200, body: new Uint8Array(32) }) });
    const page = await open(fake);
    // The in-page function applies the limit it is given; the host hands it BROWSER_FETCH_MAX_BYTES.
    fake.page.evaluate.mockImplementationOnce(async (fn: (arg: unknown) => unknown, arg: unknown) => await fn({ ...(arg as object), maxBytes: 16 }));
    await expect(page.fetch("/big", { responseType: "base64" })).rejects.toMatchObject({ code: "upstream_changed" });
    expect(BROWSER_FETCH_MAX_BYTES).toBe(20 * 1024 * 1024);
  });

  it("refuses an unknown responseType", async () => {
    const fake = setup({});
    const page = await open(fake);
    await expect(page.fetch("/t", { responseType: "blob" as never })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("an error built from browser text", () => {
  it("is scrubbed of the token, a PontixError and its cause included, and keeps its code", async () => {
    const fake = setup({ storage: { [KEY]: stored(TOKEN, inFuture()) } });
    const page = await open(fake);
    fake.page.evaluate.mockImplementationOnce(async () => stored(TOKEN, inFuture()));
    fake.page.evaluate.mockImplementationOnce(async () => {
      throw new PontixError("upstream_unavailable", `request failed: Bearer ${TOKEN}`, {
        upstreamStatus: 502,
        upstreamBody: `echo ${TOKEN}`,
        cause: new Error(`inner ${TOKEN}`),
      });
    });
    const error = (await page.fetch(`${API}/v1/lines`).catch((e: unknown) => e)) as PontixError;

    expect(error).toBeInstanceOf(PontixError);
    expect(error.code).toBe("upstream_unavailable");
    expect(error.upstreamStatus).toBe(502);
    expect(error.message).toBe("request failed: Bearer [token]");
    expect(error.upstreamBody).toBe("echo [token]");
    expect((error.cause as Error).message).toBe("inner [token]");
  });
});

describe("the size cap of a page fetch", () => {
  const capped = async (fake: ReturnType<typeof setup>, init: { responseType?: "text" | "base64" }) => {
    const page = await open(fake);
    // The host hands the in-page function BROWSER_FETCH_MAX_BYTES; a small one keeps the test small.
    fake.page.evaluate.mockImplementationOnce(async (fn: (arg: unknown) => unknown, arg: unknown) => await fn({ ...(arg as object), maxBytes: 16 }));
    return page.fetch("/f", init);
  };

  it("refuses from content-length without reading the body", async () => {
    const fake = setup({ respond: () => ({ status: 200, contentLength: "17", chunks: [new Uint8Array(17)] }) });
    await expect(capped(fake, {})).rejects.toMatchObject({ code: "upstream_changed" });
    expect(fake.streams[0]).toEqual({ cancelled: true, read: false });
  });

  it.each(["text", "base64"] as const)("stops reading a %s stream with no content-length once it passes the cap", async (responseType) => {
    const chunk = new Uint8Array(10).fill(65);
    const fake = setup({ respond: () => ({ status: 200, chunks: [chunk, chunk, chunk] }) });
    await expect(capped(fake, { responseType })).rejects.toMatchObject({ code: "upstream_changed" });
    expect(fake.streams[0]?.cancelled).toBe(true);
  });

  it("returns a streamed body that fits, as text and as base64", async () => {
    const chunks = [new TextEncoder().encode("hello "), new TextEncoder().encode("world")];
    const asText = setup({ respond: () => ({ status: 200, chunks }) });
    expect((await capped(asText, {})).text).toBe("hello world");
    const asBytes = setup({ respond: () => ({ status: 200, chunks }) });
    const result = await capped(asBytes, { responseType: "base64" });
    expect(Buffer.from(result.base64 ?? "", "base64").toString()).toBe("hello world");
  });
});

describe("the host-side size check", () => {
  it.each([
    ["text", { status: 200, contentType: null, text: "x".repeat(BROWSER_FETCH_MAX_BYTES + 1) }, undefined],
    ["base64", { status: 200, contentType: null, text: "", base64: "A".repeat(Math.ceil(((BROWSER_FETCH_MAX_BYTES + 1) * 4) / 3)) }, "base64"],
  ] as const)("refuses an oversized %s even when the page reports no problem", async (_label, returned, responseType) => {
    const fake = setup({});
    const page = await open(fake);
    fake.page.evaluate.mockImplementationOnce(async () => returned);
    await expect(page.fetch("/f", responseType === undefined ? {} : { responseType })).rejects.toMatchObject({ code: "upstream_changed" });
  });

  it("accepts a base64 body of exactly the cap, padding included", async () => {
    // 20 MiB is not a multiple of 3, so its base64 ends in "=": counting 3 bytes per 4 characters would overshoot.
    const fake = setup({});
    const page = await open(fake);
    const base64 = Buffer.alloc(BROWSER_FETCH_MAX_BYTES).toString("base64");
    fake.page.evaluate.mockImplementationOnce(async () => ({ status: 200, contentType: null, text: "", base64 }));
    await expect(page.fetch("/f", { responseType: "base64" })).resolves.toMatchObject({ status: 200 });
  });

  it("measures a no-stream text body in bytes, not characters", async () => {
    // 6 characters, 18 bytes: over a cap of 16 only when bytes are counted.
    const fake = setup({ respond: () => ({ status: 200, body: "\u20ac\u20ac\u20ac\u20ac\u20ac\u20ac" }) });
    const page = await open(fake);
    fake.page.evaluate.mockImplementationOnce(async (fn: (arg: unknown) => unknown, arg: unknown) => await fn({ ...(arg as object), maxBytes: 16 }));
    await expect(page.fetch("/f")).rejects.toMatchObject({ code: "upstream_changed" });
  });
});
