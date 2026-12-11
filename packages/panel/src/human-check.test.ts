import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  HumanChecks,
  runHumanCheck,
  type CheckBrowser,
  type CheckContext,
  type CheckOutcome,
  type CheckPage,
} from "./human-check.js";

const SPEC = { url: "https://www.shop.test/challenge", cookie: "cf_clearance" };

interface FakeOptions {
  /** Cookies the context answers with, by poll number (1-based); the last one repeats. */
  readonly cookies?: ReadonlyArray<ReadonlyArray<{ name: string; value: string }>>;
  /** Pages the default window already has when the check begins. */
  readonly existingPages?: number;
  /** The check page is closed by the owner from this poll on. */
  readonly closedAtPoll?: number;
  readonly gotoFails?: boolean;
  /** `goto` of the check page rejects (a slow challenge), but the page stays open. */
  readonly gotoTimesOut?: boolean;
  /** Where the page is when asked; the challenge itself by default. */
  readonly pageUrl?: string;
}

function fake(options: FakeOptions = {}) {
  let polls = 0;
  let closed = false;
  const page = {
    url: () => options.pageUrl ?? SPEC.url,
    goto: vi.fn(async (url: string) => {
      if (options.gotoTimesOut === true && url === SPEC.url) throw new Error("Timeout 30000ms exceeded");
      if (options.gotoFails === true && url === SPEC.url) {
        closed = true;
        throw new Error("net::ERR_NAME_NOT_RESOLVED\nmore");
      }
    }),
    close: vi.fn(async () => {
      closed = true;
    }),
    isClosed: () => closed,
  };
  const others: CheckPage[] = Array.from({ length: options.existingPages ?? 1 }, () => ({
    url: () => "about:blank",
    goto: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    isClosed: () => false,
  }));
  const cookieRows = options.cookies ?? [[]];
  const context = {
    newPage: vi.fn(async () => page),
    pages: () => others,
    cookies: vi.fn(async () => {
      polls += 1;
      if (options.closedAtPoll !== undefined && polls >= options.closedAtPoll) closed = true;
      return cookieRows[Math.min(polls, cookieRows.length) - 1] ?? [];
    }),
  } satisfies CheckContext;
  const contextClose = vi.fn();
  const browser: CheckBrowser & { contexts: () => CheckContext[] } = {
    contexts: () => [{ ...context, close: contextClose } as CheckContext],
    close: vi.fn(async () => undefined),
  };
  return { page, others, context, contextClose, browser };
}

const run = (f: ReturnType<typeof fake>, timeoutMs = 2000, signal = new AbortController().signal) =>
  runHumanCheck({ connect: async () => f.browser, pollMs: 1, timeoutMs })(SPEC, "http://browser:9223", signal);

describe("passing a human check in the browser's default window", () => {
  it("is done when the cookie appears, and closes only its own page", async () => {
    const f = fake({ cookies: [[], [], [{ name: "cf_clearance", value: "fresh" }]] });

    expect(await run(f)).toEqual({ state: "done" });
    expect(f.page.goto).toHaveBeenCalledWith(SPEC.url, expect.anything());
    expect(f.page.close).toHaveBeenCalledTimes(1);
    expect(f.others.every((page) => (page.close as ReturnType<typeof vi.fn>).mock.calls.length === 0)).toBe(true);
    // The default context is the owner's window: never closed, and a new one is never made.
    expect(f.contextClose).not.toHaveBeenCalled();
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });

  it("does not count a cookie left over from an earlier pass", async () => {
    const f = fake({ cookies: [[{ name: "cf_clearance", value: "old" }]] });

    expect(await run(f, 40)).toEqual({ state: "timeout" });
    // A page it opened is tidied up on a timeout too.
    expect(f.page.close).toHaveBeenCalledTimes(1);
  });

  it("counts a cookie whose value changed", async () => {
    const f = fake({ cookies: [[{ name: "cf_clearance", value: "old" }], [{ name: "cf_clearance", value: "old" }], [{ name: "cf_clearance", value: "new" }]] });

    expect(await run(f)).toEqual({ state: "done" });
  });

  it("keeps waiting on an unchanged cookie even on a normal-looking page", async () => {
    const f = fake({ cookies: [[{ name: "cf_clearance", value: "valid" }]], pageUrl: "https://www.shop.test/home" });

    expect(await run(f, 40)).toEqual({ state: "timeout" });
  });

  it("keeps waiting when goto times out but the page is still open", async () => {
    const f = fake({ gotoTimesOut: true, cookies: [[], [{ name: "cf_clearance", value: "fresh" }]] });

    expect(await run(f)).toEqual({ state: "done" });
  });

  it("times out, and does not hang, when the browser never answers the connection", async () => {
    const close = vi.fn(async () => undefined);
    let resolveLate: (browser: CheckBrowser) => void = () => undefined;
    const connect = () => new Promise<CheckBrowser>((resolve) => (resolveLate = resolve));
    const outcome = await runHumanCheck({ connect, pollMs: 1, timeoutMs: 30 })(SPEC, "http://browser:9223", new AbortController().signal);

    expect(outcome).toEqual({ state: "timeout" });
    // A connection that completes after the deadline is closed, not leaked.
    resolveLate({ contexts: () => [], close });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("is cancelled when the panel stops it while still connecting", async () => {
    const controller = new AbortController();
    const outcome = runHumanCheck({ connect: () => new Promise<CheckBrowser>(() => undefined), timeoutMs: 5000 })(SPEC, "http://browser:9223", controller.signal);
    controller.abort();

    expect(await outcome).toEqual({ state: "cancelled" });
  });

  it("closes a page that finishes opening after the deadline", async () => {
    const f = fake();
    let openLate: (page: CheckPage) => void = () => undefined;
    const context = { ...f.context, newPage: vi.fn(() => new Promise<CheckPage>((resolve) => (openLate = resolve))) } as CheckContext;
    const browser = { contexts: () => [context], close: vi.fn(async () => undefined) } satisfies CheckBrowser;
    const outcome = await runHumanCheck({ connect: async () => browser, pollMs: 1, timeoutMs: 30 })(SPEC, "http://browser:9223", new AbortController().signal);

    expect(outcome).toEqual({ state: "timeout" });
    expect(f.page.close).not.toHaveBeenCalled();
    openLate(f.page);
    await vi.waitFor(() => expect(f.page.close).toHaveBeenCalledTimes(1));
  });

  it("moves a late page to a neutral one when it is the window's only page", async () => {
    const f = fake({ existingPages: 0 });
    let openLate: (page: CheckPage) => void = () => undefined;
    const context = { ...f.context, newPage: vi.fn(() => new Promise<CheckPage>((resolve) => (openLate = resolve))) } as CheckContext;
    const browser = { contexts: () => [context], close: vi.fn(async () => undefined) } satisfies CheckBrowser;
    const controller = new AbortController();
    const outcome = runHumanCheck({ connect: async () => browser, pollMs: 1, timeoutMs: 2000 })(SPEC, "http://browser:9223", controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();

    expect(await outcome).toEqual({ state: "cancelled" });
    openLate(f.page);
    await vi.waitFor(() => expect(f.page.goto).toHaveBeenCalledWith(expect.stringContaining("data:text/html")));
    expect(f.page.close).not.toHaveBeenCalled();
  });

  it("ignores another cookie of the same site", async () => {
    const f = fake({ cookies: [[{ name: "session", value: "x" }]] });

    expect(await run(f, 40)).toEqual({ state: "timeout" });
  });

  it("is cancelled, and closes nothing, when the owner closes the page", async () => {
    const f = fake({ closedAtPoll: 3 });

    expect(await run(f)).toEqual({ state: "cancelled" });
    expect(f.page.close).not.toHaveBeenCalled();
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });

  it("is cancelled when the panel stops it", async () => {
    const f = fake();
    const controller = new AbortController();
    const outcome = run(f, 2000, controller.signal);
    // Once the page is open and the poll is running.
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    expect(await outcome).toEqual({ state: "cancelled" });
    expect(f.page.close).toHaveBeenCalledTimes(1);
  });

  it("moves its page to a neutral one instead of closing the window's only page", async () => {
    const f = fake({ existingPages: 0, cookies: [[], [{ name: "cf_clearance", value: "fresh" }]] });

    expect(await run(f)).toEqual({ state: "done" });
    expect(f.page.close).not.toHaveBeenCalled();
    expect(f.page.goto).toHaveBeenLastCalledWith(expect.stringContaining("data:text/html"));
  });

  it("fails, saying why, when the check page is gone after a failed load", async () => {
    const f = fake({ gotoFails: true });
    const outcome = await run(f);

    expect(outcome.state).toBe("failed");
    expect(outcome.message).toContain("ERR_NAME_NOT_RESOLVED");
    expect(f.browser.close).toHaveBeenCalledTimes(1);
  });

  it("fails when the browser cannot be reached", async () => {
    const outcome = await runHumanCheck({ connect: async () => Promise.reject(new Error("Could not reach the sign-in browser")) })(
      SPEC,
      "http://browser:9223",
      new AbortController().signal,
    );

    expect(outcome).toEqual({ state: "failed", message: "Could not reach the sign-in browser" });
  });

  it("fails when the browser has no default window", async () => {
    const outcome = await runHumanCheck({ connect: async () => ({ contexts: () => [], close: async () => undefined }) })(
      SPEC,
      "http://browser:9223",
      new AbortController().signal,
    );

    expect(outcome.state).toBe("failed");
  });
});

describe("the checks the panel runs", () => {
  const deferred = () => {
    let resolve!: (outcome: CheckOutcome) => void;
    const promise = new Promise<CheckOutcome>((done) => (resolve = done));
    return { promise, resolve };
  };

  it("is not supported without a browser to pass the check in", () => {
    const checks = new HumanChecks({ cdpUrl: undefined, run: async () => ({ state: "done" }) });

    expect(checks.supported).toBe(false);
    expect(checks.start("iryo", SPEC, "me")).toEqual({ error: "not_supported" });
  });

  it("runs one check per connector at a time", async () => {
    const pending = deferred();
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", run: () => pending.promise });
    const first = checks.start("iryo", SPEC, "me");

    expect("session" in first).toBe(true);
    expect(checks.isRunning("iryo")).toBe(true);
    expect(checks.start("iryo", SPEC, "me")).toEqual({ error: "check_in_progress" });
    // Another connector is not held up by it.
    expect("session" in checks.start("other", SPEC, "me")).toBe(true);
    pending.resolve({ state: "cancelled" });
  });

  it("reports running, then the outcome, to the panel session that started it only", async () => {
    const pending = deferred();
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", run: () => pending.promise });
    const started = checks.start("iryo", SPEC, "me");
    if (!("session" in started)) throw new Error("not started");

    expect(checks.status(started.session, "me")).toEqual({ state: "running" });
    expect(checks.status(started.session, "someone-else")).toBeUndefined();
    pending.resolve({ state: "failed", message: "boom" });
    await vi.waitFor(() => expect(checks.status(started.session, "me")).toEqual({ state: "failed", message: "boom" }));
    expect(checks.isRunning("iryo")).toBe(false);
  });

  it("keeps a pass across a restart", async () => {
    const passedFile = join(mkdtempSync(join(tmpdir(), "pontix-hc-")), "human-checks.json");
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", run: async () => ({ state: "done" }), now: () => 300, passedFile });
    const started = checks.start("iryo", SPEC, "me");
    if (!("session" in started)) throw new Error("not started");
    await vi.waitFor(() => expect(readFileSync(passedFile, "utf8")).toBe('{"iryo":300}'));

    expect(new HumanChecks({ cdpUrl: "http://browser:9223", passedFile }).passedAt("iryo")).toBe(300);
  });

  it.each([
    ["null", "null"],
    ["an array", "[1, 2]"],
    ["a scalar", "7"],
    ["invalid JSON", "{ not json"],
    ["non-numeric entries", '{"iryo":"yesterday","other":null,"third":{}}'],
  ])("loads a passed file holding %s as no passes", (_name, content) => {
    const passedFile = join(mkdtempSync(join(tmpdir(), "pontix-hc-")), "human-checks.json");
    writeFileSync(passedFile, content);
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", passedFile });

    expect(checks.passedAt("iryo")).toBeUndefined();
    expect(checks.passedAt("0")).toBeUndefined();
  });

  it("remembers when a check passed, and only then", async () => {
    let now = 100;
    const outcomes: CheckOutcome[] = [{ state: "timeout" }, { state: "done" }];
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", run: async () => outcomes.shift() as CheckOutcome, now: () => now });

    const first = checks.start("iryo", SPEC, "me");
    if (!("session" in first)) throw new Error("not started");
    await vi.waitFor(() => expect(checks.status(first.session, "me")?.state).toBe("timeout"));
    expect(checks.passedAt("iryo")).toBeUndefined();

    now = 200;
    const second = checks.start("iryo", SPEC, "me");
    if (!("session" in second)) throw new Error("not started");
    await vi.waitFor(() => expect(checks.status(second.session, "me")?.state).toBe("done"));
    expect(checks.passedAt("iryo")).toBe(200);
  });

  it("turns a runner that throws into a failure", async () => {
    const checks = new HumanChecks({ cdpUrl: "http://browser:9223", run: async () => Promise.reject(new Error("crashed")) });
    const started = checks.start("iryo", SPEC, "me");
    if (!("session" in started)) throw new Error("not started");

    await vi.waitFor(() => expect(checks.status(started.session, "me")).toEqual({ state: "failed", message: "crashed" }));
  });

  it("stops every running check when the panel closes", async () => {
    let seen: AbortSignal | undefined;
    const checks = new HumanChecks({
      cdpUrl: "http://browser:9223",
      run: (_spec, _url, signal) => {
        seen = signal;
        return new Promise(() => undefined);
      },
    });
    checks.start("iryo", SPEC, "me");
    checks.closeAll();

    expect(seen?.aborted).toBe(true);
  });
});
