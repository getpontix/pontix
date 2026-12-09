import {
  PontixError,
  RateLimiter,
  TtlCache,
  createLogger,
  defineAdapter,
  type Adapter,
  type AdapterSession,
  type CredentialSource,
} from "@pontix/core";
import { describe, expect, it } from "vitest";
import { ModuleRuntime } from "./runtime.js";

/**
 * Replacing a connector's session without restarting anything.
 *
 * The reason this is worth machinery rather than a reassignment: a session is
 * in use. A call that started before a password changed must finish against the
 * session it began with, a call that starts after must use the new one, and a
 * typo must not take down a connector that was working a second ago.
 */
const logger = createLogger("error", "probe");

function store(password: string | undefined): CredentialSource {
  return { get: (_module, field) => (field === "password" ? password : undefined) };
}

/** Records which password each session logged in with, and when it closed. */
function probe(log: string[], refuse: () => boolean = () => false): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        { name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true },
      ],
    },
    tools: [],
    async createSession(context) {
      const password = context.credentials["password"] as string;
      log.push(`open:${password}`);
      return {
        async healthcheck() {
          if (refuse()) throw new PontixError("auth_failed", "rejected");
        },
        async close() {
          log.push(`close:${password}`);
        },
      };
    },
  });
}

const open = (adapter: Adapter<AdapterSession>, password: string) =>
  ModuleRuntime.open(adapter, {}, store(password), new RateLimiter(60), logger);

describe("the file store on the context", () => {
  const saved = { name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array(1) };

  it("refuses by default, so a runtime nobody configured never writes to disk", async () => {
    const runtime = await open(probe([]), "first");
    const lease = runtime.borrow();
    await expect(lease.context.files.save(saved)).rejects.toMatchObject({ code: "not_supported" });
    lease.done();
  });

  it("is the one handed in, and survives a reload", async () => {
    const files = {
      save: async () => ({ ref: "r", name: "a.txt", mimeType: "text/plain", size: 1, expiresAt: new Date(0), url: "u" }),
      list: async () => [],
      open: () => Promise.reject(new Error("no uploads in this test")),
    };
    const runtime = await ModuleRuntime.open(probe([]), {}, store("first"), new RateLimiter(60), logger, { drainMs: 20, files });
    await runtime.reload(store("second"));
    const lease = runtime.borrow();
    expect(lease.context.files).toBe(files);
    lease.done();
  });
});

describe("replacing a session while the server runs", () => {
  it("hands out the new one once the credentials changed", async () => {
    const log: string[] = [];
    const runtime = await open(probe(log), "first");

    const before = runtime.borrow();
    expect(before.context.credentials["password"]).toBe("first");
    // Given back, so nothing is in flight: a session nobody is using is closed
    // as soon as it is replaced.
    before.done();

    await runtime.reload(store("second"));
    const after = runtime.borrow();

    expect(after.context.credentials["password"]).toBe("second");
    expect(log).toEqual(["open:first", "open:second", "close:first"]);
    after.done();
  });

  it("keeps the working session when the new credentials do not check out", async () => {
    // A typo in a password must not take down a connector that was answering
    // questions a second ago.
    const log: string[] = [];
    let refuse = false;
    const runtime = await open(
      probe(log, () => refuse),
      "good",
    );

    refuse = true;
    const outcome = await runtime.reload(store("typo"));

    expect(outcome.swapped).toBe(false);
    expect(outcome.problem).toContain("rejected");
    const kept = runtime.borrow();
    expect(kept.context.credentials["password"]).toBe("good");
    kept.done();
    // The session it opened to find out is released, not leaked.
    expect(log).toEqual(["open:good", "open:typo", "close:typo"]);
  });

  it("lets a call that started first finish against the session it began with", async () => {
    const log: string[] = [];
    const runtime = await open(probe(log), "first");

    const inFlight = runtime.borrow();
    await runtime.reload(store("second"));

    // Swapped for anybody asking now, and the old one still open for the call
    // that is using it.
    expect(runtime.borrow().session).not.toBe(inFlight.session);
    expect(log).toEqual(["open:first", "open:second"]);

    inFlight.done();
    await new Promise((done) => setTimeout(done, 0));
    expect(log).toEqual(["open:first", "open:second", "close:first"]);
  });

  it("closes a retired session only once every call using it has returned", async () => {
    const log: string[] = [];
    const runtime = await open(probe(log), "first");

    const first = runtime.borrow();
    const second = runtime.borrow();
    await runtime.reload(store("second"));

    first.done();
    await new Promise((done) => setTimeout(done, 0));
    expect(log).not.toContain("close:first");

    second.done();
    await new Promise((done) => setTimeout(done, 0));
    expect(log).toContain("close:first");
  });

  it("ignores a lease given back twice", async () => {
    // Returning one twice would close a session another call is still using.
    const log: string[] = [];
    const runtime = await open(probe(log), "first");

    const lease = runtime.borrow();
    const other = runtime.borrow();
    await runtime.reload(store("second"));
    lease.done();
    lease.done();
    await new Promise((done) => setTimeout(done, 0));

    expect(log).not.toContain("close:first");
    other.done();
  });

  it("empties what the previous account's answers were cached in", async () => {
    // Serving a cached answer fetched as somebody else is the worst kind of
    // stale, and changing a password is exactly when accounts change.
    const runtime = await open(probe([]), "first");
    const cache = new TtlCache<string>(60_000);
    cache.set("k", "answered as the first account");
    runtime.caches().set("a_tool", cache);

    await runtime.reload(store("second"));

    expect(cache.get("k")).toBeUndefined();
    // Emptied, not dropped: the map is populated once at registration, so a
    // removed entry would silently turn caching off for the rest of the run.
    expect(runtime.caches().get("a_tool")).toBe(cache);
  });

  it("never opens a session it cannot prove works", async () => {
    // The healthcheck is inside `open` on purpose: finding out on the first
    // tool call makes a connector look broken to whoever asked a question
    // rather than to whoever configured it.
    const log: string[] = [];

    await expect(open(probe(log, () => true), "bad")).rejects.toMatchObject({ code: "auth_failed" });
    expect(log).toEqual(["open:bad", "close:bad"]);
  });

  it("closes everything it is holding when the server stops", async () => {
    const log: string[] = [];
    const runtime = await open(probe(log), "first");
    const held = runtime.borrow();
    await runtime.reload(store("second"));

    await runtime.close();

    expect(log).toContain("close:first");
    expect(log).toContain("close:second");
    held.done();
  });
});

describe("the cross-process lock of a runtime", () => {
  /** A lock that counts how often it was given back. */
  const counted = () => {
    const lock = { acquired: true as const, released: 0, release: async () => void (lock.released += 1) };
    return lock;
  };

  it("is kept after a retire until every session, including swapped-out ones, has closed", async () => {
    const log: string[] = [];
    const lock = counted();
    const runtime = await ModuleRuntime.open(probe(log), {}, store("first"), new RateLimiter(60), logger, { lock });

    const old = runtime.borrow();
    await runtime.reload(store("second")); // the first session stays open for `old`
    await runtime.retire(); // the second has no lease and closes at once

    expect(log).toEqual(["open:first", "open:second", "close:second"]);
    expect(lock.released).toBe(0);

    old.done();
    await new Promise((done) => setTimeout(done, 0));

    expect(log).toContain("close:first");
    expect(lock.released).toBe(1);
  });

  it("is given back when the live session is closed with nothing else open", async () => {
    const lock = counted();
    const runtime = await ModuleRuntime.open(probe([]), {}, store("first"), new RateLimiter(60), logger, { lock });

    await runtime.retire();

    expect(lock.released).toBe(1);
  });
});
