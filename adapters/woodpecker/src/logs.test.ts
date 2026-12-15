import { describe, expect, it } from "vitest";
import { logEntries } from "./__fixtures__/fake-session.js";
import stepLog from "./__fixtures__/step-log.json" with { type: "json" };
import { LOG_LIMITS, readLog, scrub, unreadableLog } from "./logs.js";

const wanted = { lines: 40, secrets: [] as string[], charBudget: 10_000 };

describe("readLog", () => {
  it("decodes the base64 data, keeps stdout and stderr and drops the exit-code and metadata entries", () => {
    const log = readLog(stepLog, { ...wanted, secrets: ["LEAK-url-password"] });
    expect(log).toMatchObject({ status: "ok", totalLines: 5, omittedLines: 0, note: null });
    expect(log.lines).toEqual([
      "+ pnpm test",
      " RUN  v1.0.0 /workspace/acme/api",
      " FAIL  src/config.test.ts > loads an empty file",
      "AssertionError: expected undefined to equal {}",
      "Cloning https://[redacted]@forge.example/acme/api.git",
    ]);
  });

  it("returns the end of a long log and says how much came before it", () => {
    const lines = Array.from({ length: 500 }, (_, index) => `line ${index}`);
    const log = readLog(logEntries(lines), { ...wanted, lines: 3 });
    expect(log).toMatchObject({ status: "ok", totalLines: 500, omittedLines: 497, lines: ["line 497", "line 498", "line 499"] });
  });

  it("puts entries in line order even when they arrive shuffled", () => {
    const entries = logEntries(["one", "two", "three"]).reverse();
    expect(readLog(entries, wanted).lines).toEqual(["one", "two", "three"]);
  });

  it("cuts a very long line and strips what a terminal would act on", () => {
    const log = readLog(logEntries([`${"x".repeat(5000)}`, "a\u001b]0;title\u0007b\u0000c"]), wanted);
    expect(log.lines[0]).toHaveLength(LOG_LIMITS.lineChars);
    expect(log.lines[0]?.endsWith("…")).toBe(true);
    expect(log.lines[1]).toBe("abc");
  });

  it("splits an entry that holds several lines, ignores its trailing newline and keeps only the last redraw of a progress line", () => {
    const log = readLog(logEntries(["a\nb\n", "10%\r50%\r100%"]), wanted);
    expect(log.lines).toEqual(["a", "b", "100%"]);
  });

  it("drops the empty lines at the end", () => {
    expect(readLog(logEntries(["a", "", ""]), wanted).lines).toEqual(["a"]);
  });

  it("stays inside the character budget by dropping the oldest lines first", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `${String(index).padStart(3, "0")} ${"y".repeat(96)}`);
    const log = readLog(logEntries(lines), { ...wanted, lines: 100, charBudget: 1_000 });
    expect(log.lines.length).toBeLessThan(11);
    expect(log.lines.at(-1)?.startsWith("099")).toBe(true);
    expect(log.omittedLines + log.lines.length).toBe(100);
  });

  it("keeps the end of a log that is over the entry cap, and counts what it dropped", () => {
    const total = LOG_LIMITS.maxEntries + 1234;
    const entries = logEntries(Array.from({ length: total }, (_, index) => `l${index}`)).reverse();
    const log = readLog(entries, { ...wanted, lines: 2 });
    expect(log.lines).toEqual([`l${total - 2}`, `l${total - 1}`]);
    expect(log).toMatchObject({ status: "ok", totalLines: total, omittedLines: total - 2 });
  });

  it("treats null, an empty list and a log of nothing but empty lines as no log", () => {
    for (const payload of [null, undefined, [], logEntries(["", ""]), logEntries(["x"], 2)]) {
      expect(readLog(payload, wanted)).toMatchObject({ status: "none_stored", totalLines: 0, lines: [] });
    }
  });

  it("refuses an answer that is not a list", () => {
    expect(() => readLog({ error: "x" }, wanted)).toThrow();
  });

  it("reads an entry with no data as a blank line: Woodpecker stores a blank line as an empty byte slice", () => {
    expect(readLog([{ line: 0, type: 0, data: "" }, ...logEntries(["a"]).map((entry, index) => ({ ...(entry as object), line: index + 1 }))], wanted).lines).toEqual(["", "a"]);
  });
});

describe("scrub", () => {
  it("removes the saved token wherever it appears", () => {
    expect(scrub("token is wp-token-0123456789abcdef!", ["wp-token-0123456789abcdef"])).toBe("token is [redacted]!");
  });

  it("does not treat a short secret as one, so it cannot blank every 'a'", () => {
    expect(scrub("banana", ["a"])).toBe("banana");
  });

  it("removes a password in a URL and an Authorization header or bearer token", () => {
    expect(scrub("git clone https://bot:hunter2@forge.example/x.git", [])).toBe("git clone https://[redacted]@forge.example/x.git");
    expect(scrub("Authorization: Bearer abcdef0123456789", [])).toBe("Authorization: Bearer [redacted]");
    expect(scrub("curl -H 'authorization: token ghp_abcdef' x", [])).toBe("curl -H 'authorization: token [redacted]' x");
    expect(scrub("sent Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig", [])).toBe("sent Bearer [redacted]");
  });

  it.each([
    ["https://TOKEN@forge.example/x.git", "https://[redacted]@forge.example/x.git"],
    ["https://:pw@forge.example/x.git", "https://[redacted]@forge.example/x.git"],
    ["http://user:p@ss:w@rd@host/x", "http://[redacted]@host/x"],
    ["clone https://u:p@h.example/a and https://t@h.example/b", "clone https://[redacted]@h.example/a and https://[redacted]@h.example/b"],
  ])("redacts any userinfo in %s", (input, expected) => {
    expect(scrub(input, [])).toBe(expected);
  });

  it("does not eat an @ that is in a URL's path, query or fragment", () => {
    for (const line of ["https://registry.example/@scope/pkg", "https://host.example/a?mail=bob@example.com", "https://host.example#@x", "see user@host"]) {
      expect(scrub(line, [])).toBe(line);
    }
  });

  it("leaves an ordinary line alone", () => {
    expect(scrub("npm ERR! code ELIFECYCLE at https://registry.example/pkg", [])).toBe("npm ERR! code ELIFECYCLE at https://registry.example/pkg");
  });
});

describe("unreadableLog", () => {
  it("is a log with no lines and a reason", () => {
    expect(unreadableLog("too_large", "why")).toEqual({ status: "too_large", totalLines: null, omittedLines: 0, lines: [], note: "why" });
  });
});
