import { type AdapterContext, PontixError } from "@pontix/core/adapter";
import { describe, expect, it } from "vitest";
import { fakeBrowser, html, json } from "./__fixtures__/fake-browser.js";
import { BOT_DETECTION_PAGE, CHALLENGE_PAGE, KEY_A, KEY_B, OTHER_PAGE, offerPage, resultsPage, SIGNIN_PAGE } from "./__fixtures__/indeed.js";
import { createSession } from "./session.js";

const contextWith = (browser?: ReturnType<typeof fakeBrowser>): AdapterContext => ({ browser: browser?.host }) as unknown as AdapterContext;
const query = { keyword: "desarrollador", location: "Madrid" } as const;

const failure = async (run: () => Promise<unknown>): Promise<{ code?: string; message: string; upstreamStatus?: number }> => {
  try {
    await run();
  } catch (error) {
    return error as { code?: string; message: string; upstreamStatus?: number };
  }
  return { message: "did not throw" };
};

describe("the session", () => {
  it("opens the home page, then reads one search with one same-origin GET that accepts HTML, and closes the page", async () => {
    const browser = fakeBrowser({ "/jobs?": html(resultsPage()) });
    const page = await (await createSession(contextWith(browser))).search({ ...query, postedWithin: "week" });

    expect(page.count).toBe(2043);
    expect(page.shown).toBeGreaterThan(0);
    expect(browser.pages).toHaveLength(1);
    expect(browser.pages[0]?.url).toBe("https://es.indeed.com/");
    expect(browser.pages[0]?.requests).toEqual([
      { target: "/jobs?q=desarrollador&l=Madrid&fromage=7", init: { method: "GET", headers: { accept: "text/html" } } },
    ]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("reads one offer with one GET of the search path that opens it, from a key or a link", async () => {
    const browser = fakeBrowser({ "vjk=": html(offerPage()) });
    const offer = await (await createSession(contextWith(browser))).offer(KEY_A);

    expect(offer.id).toBe(KEY_A);
    expect(browser.pages[0]?.requests.map((request) => request.target)).toEqual([`/jobs?l=Espa%C3%B1a&vjk=${KEY_A}`]);
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("refuses a malformed search or key before opening any page", async () => {
    const browser = fakeBrowser({});
    const session = await createSession(contextWith(browser));
    expect((await failure(() => session.search({}))).code).toBe("invalid_input");
    expect((await failure(() => session.offer("nope"))).code).toBe("invalid_input");
    expect(browser.pages).toEqual([]);
  });

  it("says not_supported without a browser", async () => {
    expect((await failure(async () => (await createSession(contextWith())).search(query))).code).toBe("not_supported");
  });

  it("is invalid_input when the page opened another offer than the one asked for", async () => {
    const browser = fakeBrowser({ "vjk=": html(offerPage()) });
    expect((await failure(async () => (await createSession(contextWith(browser))).offer(KEY_B))).code).toBe("invalid_input");
  });

  it("is invalid_input when the page carries no offer (the key does not exist)", async () => {
    const browser = fakeBrowser({ "vjk=": html(resultsPage({ results: [] })) });
    expect((await failure(async () => (await createSession(contextWith(browser))).offer(KEY_A))).code).toBe("invalid_input");
  });
});

describe("the human check", () => {
  it("is asked for when Cloudflare's interstitial answers, even with a 403, for a search and for an offer", async () => {
    for (const status of [200, 403, 503]) {
      const browser = fakeBrowser({ "/jobs": html(CHALLENGE_PAGE, status) });
      const session = await createSession(contextWith(browser));
      const searched = await failure(() => session.search(query));
      expect(searched.code, String(status)).toBe("human_check_required");
      expect(searched.message).toContain("human");
      expect((await failure(() => session.offer(KEY_A))).code, String(status)).toBe("human_check_required");
      expect(browser.pages.every((page) => page.closed)).toBe(true);
    }
  });

  it("is asked for when the browser landed off the site's own host on the home page, with no request made", async () => {
    const browser = fakeBrowser({}, "https://example.com/");
    expect((await failure(async () => (await createSession(contextWith(browser))).search(query))).code).toBe("human_check_required");
    expect(browser.pages[0]?.requests).toEqual([]);
    expect(browser.pages[0]?.closed).toBe(true);
  });
});

describe("the sign-in wall and the block", () => {
  it("says Indeed asked for sign-in, as upstream_unavailable, on the bot-detection page and on the sign-in page", async () => {
    for (const page of [BOT_DETECTION_PAGE, SIGNIN_PAGE]) {
      const browser = fakeBrowser({ "/jobs": html(page) });
      const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
      expect(error.code).toBe("upstream_unavailable");
      expect(error.message).toContain("sign in");
      expect(error.message).toContain("anonymous");
    }
  });

  it("treats a 401 or 403 that is not a challenge the same way, with the status", async () => {
    for (const status of [401, 403]) {
      const browser = fakeBrowser({ "/jobs": html("<html>Forbidden</html>", status) });
      expect(await failure(async () => (await createSession(contextWith(browser))).offer(KEY_A)), String(status)).toMatchObject({
        code: "upstream_unavailable",
        upstreamStatus: status,
      });
    }
  });

  it("treats a fetch that throws (the cross-origin redirect to secure.indeed.com) as a sign-in request, and closes the page", async () => {
    const browser = fakeBrowser({});
    const original = browser.host.open.bind(browser.host);
    browser.host.open = async (url) => {
      const page = await original(url);
      return { ...page, url: page.url, fetch: async () => Promise.reject(new TypeError("Failed to fetch")), close: page.close };
    };
    const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message).toContain("sign in");
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("reports any other browser failure with its own reason, not as a sign-in request", async () => {
    const browser = fakeBrowser({});
    const original = browser.host.open.bind(browser.host);
    browser.host.open = async (url) => {
      const page = await original(url);
      return { ...page, url: page.url, fetch: async () => Promise.reject(new Error("Target closed")), close: page.close };
    };
    const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message).toContain("Target closed");
    expect(error.message).not.toContain("sign in");
    expect(browser.pages[0]?.closed).toBe(true);
  });

  it("passes on an error the browser host already classified", async () => {
    const browser = fakeBrowser({});
    const original = browser.host.open.bind(browser.host);
    browser.host.open = async (url) => {
      const page = await original(url);
      const moved = new PontixError("upstream_unavailable", "The page moved to https://elsewhere.example, which is not a declared origin.");
      return { ...page, url: page.url, fetch: async () => Promise.reject(moved), close: page.close };
    };
    const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
    expect(error.message).toBe("The page moved to https://elsewhere.example, which is not a declared origin.");
  });
});

describe("upstream errors", () => {
  it("maps 429 to rate_limited and 5xx to upstream_unavailable, with the status", async () => {
    const limited = fakeBrowser({ "/jobs": html("", 429) });
    expect(await failure(async () => (await createSession(contextWith(limited))).search(query))).toMatchObject({ code: "rate_limited", upstreamStatus: 429 });
    for (const status of [500, 502, 503]) {
      const down = fakeBrowser({ "/jobs": html("<html>down</html>", status) });
      expect(await failure(async () => (await createSession(contextWith(down))).offer(KEY_A)), String(status)).toMatchObject({ code: "upstream_unavailable", upstreamStatus: status });
    }
  });

  it("maps a missing page to invalid_input", async () => {
    const gone = fakeBrowser({ "/jobs": html(OTHER_PAGE, 404) });
    expect((await failure(async () => (await createSession(contextWith(gone))).offer(KEY_A))).code).toBe("invalid_input");
  });

  it("maps a page of another shape, and a non-HTML answer, to upstream_changed and upstream_unavailable", async () => {
    const other = fakeBrowser({ "/jobs": html(OTHER_PAGE) });
    expect((await failure(async () => (await createSession(contextWith(other))).search(query))).code).toBe("upstream_changed");
    const data = fakeBrowser({ "/jobs": json({ not: "html" }) });
    expect((await failure(async () => (await createSession(contextWith(data))).search(query))).code).toBe("upstream_unavailable");
  });

  it("wraps a browser that cannot open the page as upstream_unavailable", async () => {
    const browser = fakeBrowser({});
    browser.host.open = async () => Promise.reject(new Error("browser gone"));
    const error = await failure(async () => (await createSession(contextWith(browser))).search(query));
    expect(error.code).toBe("upstream_unavailable");
    expect(error.message).toContain("browser gone");
  });

  it("has nothing to prove at healthcheck and nothing to close", async () => {
    const session = await createSession(contextWith());
    await expect(session.healthcheck?.()).resolves.toBeUndefined();
    await expect(session.close?.()).resolves.toBeUndefined();
  });
});
