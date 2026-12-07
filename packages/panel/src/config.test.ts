import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { consentState, readConfig, setConsent, toggle, writeConfig } from "./config.js";

/**
 * `pontix serve` follows this file while it runs, so how it is written matters
 * as much as what it says.
 */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pontix-panel-config-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("writing the panel config", () => {
  it("round-trips and leaves only the config behind", () => {
    const path = join(dir, "panel.json");

    writeConfig(path, { enabled: ["gcal", "wallapop"] });
    writeConfig(path, { enabled: ["gcal"] });

    expect(readConfig(path)).toEqual({ enabled: ["gcal"] });
    // The staging file is renamed over the config, not left beside it.
    expect(readdirSync(dir)).toEqual(["panel.json"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("creates the directory when there is none", () => {
    const path = join(dir, "nested", "panel.json");

    writeConfig(path, { enabled: ["gcal"] });

    expect(readConfig(path)).toEqual({ enabled: ["gcal"] });
  });

  it("replaces the file whole: the old content is never mixed with the new", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: Array.from({ length: 500 }, (_, i) => `module-${i}`) }));
    const before = statSync(path).ino;

    writeConfig(path, { enabled: ["gcal"] });

    // A rename puts a different file in place; rewriting the same file in
    // place is what would reuse the inode, and what a reader could catch
    // half done.
    expect(statSync(path).ino).not.toBe(before);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ enabled: ["gcal"] });
  });

  it("leaves no partial file when the write cannot complete", () => {
    // A directory where the file should be: the rename is refused.
    const path = join(dir, "panel.json");
    mkdirSync(path);
    writeFileSync(join(path, "keep"), "x");

    expect(() => writeConfig(path, { enabled: ["gcal"] })).toThrow();

    expect(readdirSync(dir)).toEqual(["panel.json"]);
    expect(readdirSync(path)).toEqual(["keep"]);
  });
});

describe("third-party consent in the panel config", () => {
  it("round-trips and keeps keys it does not own", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: ["infojobs"], theme: "dark" }));

    writeConfig(path, setConsent(readConfig(path), "infojobs", "search_offers", ["offer text"]));

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      enabled: ["infojobs"],
      theme: "dark",
      thirdPartyConsent: { infojobs: { search_offers: ["offer text"] } },
    });
    expect(readConfig(path).thirdPartyConsent).toEqual({ infojobs: { search_offers: ["offer text"] } });
  });

  it("keeps consent when enabled changes, and enabled when consent changes", () => {
    const path = join(dir, "panel.json");
    writeConfig(path, setConsent({ enabled: ["infojobs"] }, "infojobs", "search_offers", ["a"]));

    writeConfig(path, toggle(readConfig(path), "gcal", true));
    expect(readConfig(path)).toEqual({ enabled: ["gcal", "infojobs"], thirdPartyConsent: { infojobs: { search_offers: ["a"] } } });

    writeConfig(path, setConsent(readConfig(path), "infojobs", "search_offers", undefined));
    expect(readConfig(path)).toEqual({ enabled: ["gcal", "infojobs"] });
    expect(JSON.parse(readFileSync(path, "utf8"))).not.toHaveProperty("thirdPartyConsent");
  });

  it("drops empty module objects on revoke but keeps the other tools", () => {
    const base = setConsent(setConsent({ enabled: [] }, "m", "a", ["x"]), "m", "b", ["y"]);

    expect(setConsent(base, "m", "a", undefined).thirdPartyConsent).toEqual({ m: { b: ["y"] } });
    expect(setConsent(setConsent(base, "m", "a", undefined), "m", "b", undefined).thirdPartyConsent).toBeUndefined();
  });

  it("reads only well-formed consent", () => {
    const path = join(dir, "panel.json");
    writeFileSync(
      path,
      JSON.stringify({ enabled: [], thirdPartyConsent: { ok: { a: ["x"], bad: ["x", 1], worse: "x" }, "../no": { a: ["x"] }, list: [] } }),
    );

    expect(readConfig(path).thirdPartyConsent).toEqual({ ok: { a: ["x"] } });
  });

  it("tells allowed, stale and none apart", () => {
    const config = setConsent({ enabled: [] }, "m", "t", ["names"]);

    expect(consentState(config, "m", "t", ["names"])).toBe("allowed");
    expect(consentState(config, "m", "t", ["names", "addresses"])).toBe("stale");
    expect(consentState(config, "m", "other", ["names"])).toBe("none");
  });
});
