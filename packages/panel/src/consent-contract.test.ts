import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_PERMISSIONS } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// The CLI does not depend on the panel, and must not: the server cannot carry a
// web interface it does not need. The panel may depend on the CLI for its tests,
// which is the direction that makes this contract checkable without a cycle.
import { readEnabledIds, readPanelChoice, readThirdPartyConsent } from "@pontix/cli/dist/enabled.js";
import { setConsent, toggle, writeConfig, readConfig, inspectConfig, type PanelConfig } from "./config.js";

/**
 * What the panel writes is what `pontix serve` reads. Both parse consent with
 * core's shared parser, but each side still keeps its own code for the rest of
 * the file (the panel's writer and serializer, the CLI's reader of `enabled`
 * and of a missing or broken file), so only a test that runs the real writer
 * into the real reader notices when one of them changes alone. The reader runs
 * from source (see vitest.config.ts), never from a possibly stale build.
 */
// What a file without a `permissions` key reads as.
const NONE = { policy: NO_PERMISSIONS, problems: [] };

describe("panel.json: panel writer to `pontix serve` reader", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-contract-"));
    path = join(dir, "panel.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const KINDS = ["names", "email addresses"];

  it("reads the choice and the consent exactly as the panel wrote them", () => {
    let config: PanelConfig = { enabled: [] };
    config = toggle(config, "padel", true);
    config = toggle(config, "google-calendar", true);
    config = setConsent(config, "padel", "roster", KINDS);
    config = setConsent(config, "padel", "search_courts", ["names"]);
    writeConfig(path, config);

    const expected = { padel: { roster: KINDS, search_courts: ["names"] } };
    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: ["google-calendar", "padel"], consent: expected, permissions: NONE });
    expect(readThirdPartyConsent(path)).toEqual(expected);
    expect(readEnabledIds(path)).toEqual(["google-calendar", "padel"]);
    // And the panel reads back what it wrote, so the two sides see one consent.
    expect(readConfig(path).thirdPartyConsent).toEqual(expected);
  });

  it("reads no consent once the panel has revoked all of it", () => {
    let config = setConsent(toggle({ enabled: [] }, "padel", true), "padel", "roster", KINDS);
    writeConfig(path, config);
    config = setConsent(readConfig(path), "padel", "roster", undefined);
    writeConfig(path, config);

    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: ["padel"], consent: {}, permissions: NONE });
    expect(readThirdPartyConsent(path)).toEqual({});
  });

  it("reads an empty choice as chosen, not as nothing recorded", () => {
    writeConfig(path, { enabled: [] });

    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: [], consent: {}, permissions: NONE });
  });

  it("reads a file without `enabled` as a choice of no module, as the panel does", () => {
    // Only consent, e.g. written by hand or by a future panel.
    writeFileSync(path, JSON.stringify({ thirdPartyConsent: { padel: { roster: KINDS } } }));

    const expected = { padel: { roster: KINDS } };
    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: [], consent: expected, permissions: NONE });
    expect(readEnabledIds(path)).toEqual([]);
    expect(readConfig(path)).toEqual({ enabled: [], thirdPartyConsent: expected });

    writeFileSync(path, "{}");
    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: [], consent: {}, permissions: NONE });
    expect(readEnabledIds(path)).toEqual([]);
  });

  it("agrees with the panel that a non-object file, or a non-array `enabled`, is unreadable", () => {
    for (const body of ["[]", "null", "7", '{"enabled":null}', '{"enabled":"padel"}', "{not json"]) {
      writeFileSync(path, body);
      expect(readPanelChoice(path)).toEqual({ state: "unreadable" });
      expect(readEnabledIds(path)).toBeUndefined();
      expect(inspectConfig(path).state).toBe("unreadable");
    }
  });

  it("agrees with the panel on what is not valid: a module id that is not a plain id is no consent to either", () => {
    // Hand-edited, since the panel's own writer never produces it.
    writeFileSync(path, JSON.stringify({ enabled: ["padel"], thirdPartyConsent: { "../x": { roster: KINDS }, padel: { roster: KINDS } } }));

    const expected = { padel: { roster: KINDS } };
    expect(readThirdPartyConsent(path)).toEqual(expected);
    expect(readConfig(path).thirdPartyConsent).toEqual(expected);
  });

  it("keeps the keys it does not own through a write, which the server ignores", () => {
    writeFileSync(path, JSON.stringify({ enabled: ["padel"], futureKey: { a: 1 } }));
    writeConfig(path, setConsent(readConfig(path), "padel", "roster", KINDS));

    expect(readPanelChoice(path)).toEqual({ state: "chosen", ids: ["padel"], consent: { padel: { roster: KINDS } }, permissions: NONE });
  });

  it("hands the permissions it wrote, or only carried through a toggle, to the server as they are", () => {
    const permissions = { padel: { deny: [{ access: "write", account: "work" }], allowWrites: [{ tool: "book", account: "@primary" }] } };
    writeFileSync(path, JSON.stringify({ enabled: ["padel"], permissions }));

    writeConfig(path, toggle(readConfig(path), "gcal", true));

    const choice = readPanelChoice(path);
    expect(choice.state === "chosen" && choice.permissions.problems).toEqual([]);
    expect(choice.state === "chosen" && choice.permissions.policy.connectors.get("padel")).toEqual({
      unreadable: false,
      deny: [{ access: "write", account: "work" }],
      allowWrites: [{ tool: "book", account: "@primary" }],
    });
  });
});
