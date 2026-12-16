import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { humanCheckNeeded, readActivity, type CallEvent } from "./status.js";

/**
 * Whether pontix is up, which the report's age cannot answer.
 *
 * `pontix serve` writes when it starts and when a tool is called, and nothing
 * in between — so a server that came up an hour ago and served nothing looks
 * exactly like one that died an hour ago. The process id it recorded is the
 * only thing in the file that settles it.
 */
function publish(pid: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "conduit-status-"));
  const path = join(dir, "status.json");
  writeFileSync(
    path,
    JSON.stringify({ startedAt: 1, updatedAt: 2, pid, modules: [], events: [] }),
  );
  return path;
}

describe("telling whether the server that wrote this is still up", () => {
  it("says yes for a process that exists", () => {
    // This one, which certainly does.
    expect(readActivity(publish(process.pid)).running).toBe(true);
  });

  it("says no for one that does not", () => {
    // Above the default pid ceiling on every platform this runs on, so it
    // cannot collide with something real.
    expect(readActivity(publish(4_194_305)).running).toBe(false);
  });

  it("says yes for a process it is not allowed to signal", () => {
    // pid 1 exists and belongs to root. `EPERM` means "there is one, and it is
    // not yours" — which is still an answer of yes, and reading it as no would
    // report a running server as stopped for anybody who started it as another
    // user.
    expect(readActivity(publish(1)).running).toBe(true);
  });

  it("says nothing at all when the report predates the panel looking", () => {
    // An older `pontix serve` wrote no pid. Guessing would be worse than
    // admitting the file cannot answer.
    const activity = readActivity(publish(undefined));

    expect(activity.reported).toBe(true);
    expect(activity.running).toBeUndefined();
    expect(activity.pid).toBeUndefined();
  });

  it("refuses a pid that is not one", () => {
    for (const nonsense of [0, -1, 1.5, "12" as unknown]) {
      const activity = readActivity(publish(nonsense));

      expect(activity.running, String(nonsense)).not.toBe(true);
    }
  });

  it("reports nothing rather than guessing when there is no file", () => {
    expect(readActivity(join(tmpdir(), "conduit-absent", "status.json")).reported).toBe(false);
  });
});

describe("reading whether the server allows third-party data", () => {
  function publishWith(extra: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), "conduit-status-"));
    const path = join(dir, "status.json");
    writeFileSync(path, JSON.stringify({ startedAt: 1, updatedAt: 2, pid: process.pid, modules: [], events: [], ...extra }));
    return path;
  }

  it("passes the flag through when the server reports it, either way", () => {
    expect(readActivity(publishWith({ allowThirdPartyData: true })).allowThirdPartyData).toBe(true);
    expect(readActivity(publishWith({ allowThirdPartyData: false })).allowThirdPartyData).toBe(false);
  });

  it("leaves it absent for a report from an older server, rather than reading it as off", () => {
    expect(readActivity(publishWith({})).allowThirdPartyData).toBeUndefined();
    expect(readActivity(publishWith({})) ).not.toHaveProperty("allowThirdPartyData");
  });

  it("ignores a value that is not a boolean", () => {
    expect(readActivity(publishWith({ allowThirdPartyData: "yes" }))).not.toHaveProperty("allowThirdPartyData");
  });

  it("reads what --allow-writes opens, and nothing from a value of another shape", () => {
    expect(readActivity(publishWith({ allowWrites: true })).allowWrites).toBe(true);
    expect(readActivity(publishWith({ allowWrites: false })).allowWrites).toBe(false);
    expect(readActivity(publishWith({ allowWrites: ["shop:work"] })).allowWrites).toEqual(["shop:work"]);
    expect(readActivity(publishWith({}))).not.toHaveProperty("allowWrites");
    expect(readActivity(publishWith({ allowWrites: [1] }))).not.toHaveProperty("allowWrites");
    expect(readActivity(publishWith({ allowWrites: "all" }))).not.toHaveProperty("allowWrites");
    // Per module, what the server bound `--allow-writes` to; a malformed entry is ignored.
    expect(
      readActivity(
        publishWith({
          modules: [
            { id: "shop", writeBinding: { primary: "casa", legacyDefault: true } },
            { id: "bad", writeBinding: { primary: 1, legacyDefault: true } },
            { id: "none" },
          ],
        }),
      ).writeBindings,
    ).toEqual({ shop: { primary: "casa", legacyDefault: true } });
    expect(readActivity(publishWith({ modules: [{ id: "none" }] }))).not.toHaveProperty("writeBindings");
  });
});

describe("telling whether a connector needs its human check passed", () => {
  const event = (at: number, code?: string, module = "iryo"): CallEvent => ({
    at,
    module,
    tool: "search",
    outcome: code === undefined ? "ok" : "error",
    durationMs: 1,
    ...(code === undefined ? {} : { code }),
  });

  it("is needed when the latest call failed with human_check_required", () => {
    // The report lists newest first, but the answer must not depend on the order.
    expect(humanCheckNeeded([event(20, "human_check_required"), event(10)], "iryo")).toBe(true);
    expect(humanCheckNeeded([event(10), event(20, "human_check_required")], "iryo")).toBe(true);
  });

  it("is cleared by a later successful call", () => {
    expect(humanCheckNeeded([event(30), event(20, "human_check_required")], "iryo")).toBe(false);
  });

  it("is not needed when the latest failure is another code, or there is no call", () => {
    expect(humanCheckNeeded([event(30, "upstream_unavailable"), event(20, "human_check_required")], "iryo")).toBe(false);
    expect(humanCheckNeeded([], "iryo")).toBe(false);
  });

  it("looks only at that connector's calls", () => {
    expect(humanCheckNeeded([event(30, "human_check_required", "other"), event(20)], "iryo")).toBe(false);
  });

  it("is cleared by a check passed after that call, not by one passed before it", () => {
    const events = [event(20, "human_check_required")];
    expect(humanCheckNeeded(events, "iryo", 25)).toBe(false);
    expect(humanCheckNeeded(events, "iryo", 15)).toBe(true);
  });
});
