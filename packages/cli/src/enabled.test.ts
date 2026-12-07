import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseConsent, readEnabledIds, readPanelChoice, readThirdPartyConsent, selectEnabled } from "./enabled.js";

/**
 * The file the control panel writes and the server reads.
 *
 * This is the only thing that makes the panel's switches mean anything: before
 * it existed, the panel wrote a choice that nothing ever read, and toggling a
 * module changed nothing at all.
 */
let dir: string;
const write = (value: unknown) => {
  const path = join(dir, "panel.json");
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  return path;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conduit-enabled-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("reading the operator's choice", () => {
  it("reads the ids the panel wrote", () => {
    expect(readEnabledIds(write({ enabled: ["mercadona", "gcal"] }))).toEqual([
      "mercadona",
      "gcal",
    ]);
  });

  it("distinguishes an empty choice from no choice", () => {
    // These mean opposite things: one is "run nothing", the other is "nobody
    // has decided, so run what is installed". Collapsing them would either
    // ignore the panel or start an empty server in silence.
    expect(readEnabledIds(write({ enabled: [] }))).toEqual([]);
    expect(readEnabledIds(join(dir, "absent.json"))).toBeUndefined();
  });

  it("treats a damaged file as no choice, rather than refusing to start", () => {
    // A server that will not boot because a web interface wrote half a file is
    // worse than one that runs everything installed.
    expect(readEnabledIds(write("{ half writ"))).toBeUndefined();
    expect(readEnabledIds(write({}))).toBeUndefined();
    expect(readEnabledIds(write({ enabled: "mercadona" }))).toBeUndefined();
  });

  it("ignores entries that are not usable ids", () => {
    expect(readEnabledIds(write({ enabled: ["mercadona", "", 42, null, "gcal"] }))).toEqual([
      "mercadona",
      "gcal",
    ]);
  });
});

describe("narrowing what is installed to what was chosen", () => {
  const installed = ["mercadona", "gcal", "wallapop"];

  it("runs everything installed when nobody has chosen", () => {
    expect(selectEnabled(installed, undefined)).toEqual(installed);
  });

  it("runs only what was chosen", () => {
    expect(selectEnabled(installed, ["gcal"])).toEqual(["gcal"]);
  });

  it("runs nothing when nothing was chosen", () => {
    // The caller turns this into an error naming what *is* installed, which is
    // the only useful thing to say at that point.
    expect(selectEnabled(installed, [])).toEqual([]);
  });

  it("ignores a chosen module that is not installed", () => {
    // The panel's file outlives an uninstall, so a stale id must not become a
    // startup failure.
    expect(selectEnabled(installed, ["gcal", "lupa"])).toEqual(["gcal"]);
  });

  it("keeps the discovered order, not the order they were chosen in", () => {
    expect(selectEnabled(installed, ["wallapop", "mercadona"])).toEqual([
      "mercadona",
      "wallapop",
    ]);
  });
});

describe("reading the choice while the server runs", () => {
  it("tells a missing file, a choice and an unreadable file apart", () => {
    expect(readPanelChoice(join(dir, "absent.json"))).toEqual({ state: "none" });
    expect(readPanelChoice(write({ enabled: ["gcal"] }))).toEqual({ state: "chosen", ids: ["gcal"], consent: {} });
    expect(readPanelChoice(write({ enabled: [] }))).toEqual({ state: "chosen", ids: [], consent: {} });
    // Unlike at startup, where this means "nothing was decided": a running
    // server has a current set to keep.
    expect(readPanelChoice(write("{ half writ"))).toEqual({ state: "unreadable" });
    expect(readPanelChoice(write({}))).toEqual({ state: "unreadable" });
    expect(readPanelChoice(write("null"))).toEqual({ state: "unreadable" });
  });
});

describe("reading third-party consent", () => {
  const consent = { padel: { padel_roster: ["names"], padel_lookup: ["email addresses", "names"] } };

  it("reads what the panel recorded, next to the choice", () => {
    const choice = readPanelChoice(write({ enabled: ["padel"], thirdPartyConsent: consent }));

    expect(choice).toEqual({ state: "chosen", ids: ["padel"], consent });
    expect(readThirdPartyConsent(write({ enabled: ["padel"], thirdPartyConsent: consent }))).toEqual(consent);
  });

  it("means no consent when the key, the file or the choice is missing", () => {
    expect(readThirdPartyConsent(write({ enabled: ["padel"] }))).toEqual({});
    expect(readThirdPartyConsent(join(dir, "absent.json"))).toEqual({});
    expect(readThirdPartyConsent(write("{ not json"))).toEqual({});
  });

  it("drops malformed entries instead of failing or granting them", () => {
    expect(parseConsent("yes")).toEqual({});
    expect(parseConsent(["padel"])).toEqual({});
    expect(parseConsent({ padel: "everything" })).toEqual({});
    expect(parseConsent({ padel: ["roster"] })).toEqual({});
    expect(parseConsent({ padel: { roster: "names" } })).toEqual({});
    expect(
      parseConsent({
        padel: { roster: ["names", 7], lookup: ["names"], bad: null },
        tennis: { x: "all" },
      }),
    ).toEqual({ padel: { lookup: ["names"] } });
  });

  it("keeps serving the modules when the consent is malformed", () => {
    expect(readPanelChoice(write({ enabled: ["padel"], thirdPartyConsent: 5 }))).toEqual({
      state: "chosen",
      ids: ["padel"],
      consent: {},
    });
  });
});
