import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuideStore, guideAnswer } from "./guide.js";
import { cleanClientName, readActivity } from "./status.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-guide-"));
});
afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

describe("the guide record", () => {
  it("says there is no guide when nothing was ever recorded", () => {
    expect(new GuideStore(join(dir, "g.json")).read()).toBe("none");
  });

  it("is pending after it is marked, and a new store (a restart) reads the same", () => {
    const path = join(dir, "g.json");
    expect(new GuideStore(path).markPending()).toBe(true);
    expect(new GuideStore(path).read()).toBe("pending");
  });

  it("is written aside and renamed, readable by its owner only, and leaves nothing behind", () => {
    const path = join(dir, "state", "g.json");
    new GuideStore(path).markPending();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "state"))).toEqual(["g.json"]);
  });

  it("is finished for good: finishing is final, and a later setup does not bring it back", () => {
    const store = new GuideStore(join(dir, "g.json"));
    store.markPending();
    expect(store.finish()).toBe(true);
    expect(store.read()).toBe("finished");
    expect(store.markPending()).toBe(true);
    expect(new GuideStore(join(dir, "g.json")).read()).toBe("finished");
  });

  it.each([
    ["not JSON", "{{{"],
    ["empty", ""],
    ["a number", "3"],
    ["null", "null"],
    ["another version", '{"version":2,"state":"pending"}'],
    ["an unknown state", '{"version":1,"state":"later"}'],
  ])("reads a corrupt record (%s) as no guide, never as an error", (_name, text) => {
    const path = join(dir, "g.json");
    writeFileSync(path, text);
    expect(new GuideStore(path).read()).toBe("none");
  });

  it("recovers from a corrupt record on the next write", () => {
    const path = join(dir, "g.json");
    writeFileSync(path, "garbage");
    expect(new GuideStore(path).markPending()).toBe(true);
    expect(new GuideStore(path).read()).toBe("pending");
  });

  it("reports a failed write instead of throwing, and leaves no partial file", () => {
    // A directory where the file should be: the rename cannot succeed.
    const path = join(dir, "g.json");
    mkdirSync(path);
    const store = new GuideStore(path);
    expect(store.markPending()).toBe(false);
    expect(store.finish()).toBe(false);
    expect(store.read()).toBe("none");
    expect(readdirSync(dir)).toEqual(["g.json"]);
  });

  it("stores no more than its version and state", () => {
    const path = join(dir, "g.json");
    new GuideStore(path).markPending();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, state: "pending" });
  });
});

describe("what the page is told about a client connecting", () => {
  const activity = (clients?: { count: number; lastAt?: number; lastName?: string }) => ({
    reported: true,
    events: [],
    ...(clients === undefined ? {} : { clients }),
  });

  it("says nothing when the guide is not pending", () => {
    expect(guideAnswer("none", activity({ count: 3, lastAt: 5 }))).toEqual({ pending: false });
    expect(guideAnswer("finished", activity())).toEqual({ pending: false });
  });

  it("marks a server that does not report it as unsupported, so the page claims nothing", () => {
    expect(guideAnswer("pending", activity())).toEqual({ pending: true, connection: { supported: false } });
    expect(guideAnswer("pending", { reported: false, events: [] })).toEqual({ pending: true, connection: { supported: false } });
  });

  it("separates nobody has connected yet from not reported", () => {
    expect(guideAnswer("pending", activity({ count: 0 }))).toEqual({ pending: true, connection: { supported: true } });
  });

  it("carries the last time and the client's name", () => {
    expect(guideAnswer("pending", activity({ count: 2, lastAt: 99, lastName: "claude-code" }))).toEqual({
      pending: true,
      connection: { supported: true, lastAt: 99, client: "claude-code" },
    });
  });
});

describe("reading the client signal from the status file", () => {
  const write = (body: unknown): string => {
    const path = join(dir, "status.json");
    writeFileSync(path, JSON.stringify(body));
    return path;
  };

  it("reads the count, the time and a cleaned name", () => {
    const read = readActivity(write({ events: [], clients: { count: 2, lastAt: 7, lastName: "  Claude‮ Code  " } }));
    expect(read.clients).toEqual({ count: 2, lastAt: 7, lastName: "Claude Code" });
  });

  it("is absent for an older server", () => {
    expect(readActivity(write({ events: [] })).clients).toBeUndefined();
  });

  it.each([[null], ["x"], [{ count: "3" }], [{ count: -1 }], [{ lastAt: 1 }]])("ignores a malformed block %j", (clients) => {
    expect(readActivity(write({ events: [], clients })).clients).toBeUndefined();
  });

  it("drops a time that is not a number", () => {
    expect(readActivity(write({ events: [], clients: { count: 1, lastAt: "now" } })).clients).toEqual({ count: 1 });
  });
});

describe("the client's self-declared name", () => {
  it("strips control and direction characters, collapses space and caps the length", () => {
    expect(cleanClientName("a\u0000b\nc‮d")).toBe("a b c d");
    expect(cleanClientName("x".repeat(200))).toHaveLength(64);
    expect(cleanClientName("😀".repeat(100))).toBe("😀".repeat(64));
  });

  it("keeps markup as plain text: the page escapes it, it is not this function's job", () => {
    expect(cleanClientName('<img src=x onerror=alert(1)>')).toBe("<img src=x onerror=alert(1)>");
  });

  it("is nothing when there is nothing left", () => {
    expect(cleanClientName("   ")).toBeUndefined();
    expect(cleanClientName("\u0000‮")).toBeUndefined();
    expect(cleanClientName(5)).toBeUndefined();
  });
});
