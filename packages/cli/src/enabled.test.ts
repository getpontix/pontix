import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_PERMISSIONS } from "@pontix/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { permissionsAtStartup, readEnabledIds, readMcpServers, readPanelChoice, readPermissions, readThirdPartyConsent, selectEnabled } from "./enabled.js";

/**
 * The file the control panel writes and the server reads.
 *
 * This is the only thing that makes the panel's switches mean anything: before
 * it existed, the panel wrote a choice that nothing ever read, and toggling a
 * module changed nothing at all.
 */
// What a file without a `permissions` key reads as.
const NONE = { policy: NO_PERMISSIONS, problems: [] };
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
    expect(readEnabledIds(write({ enabled: "mercadona" }))).toBeUndefined();
    expect(readEnabledIds(write([]))).toBeUndefined();
  });

  it("reads an object without `enabled` as no module chosen, like the panel", () => {
    expect(readEnabledIds(write({}))).toEqual([]);
    expect(readEnabledIds(write({ thirdPartyConsent: {} }))).toEqual([]);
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
    expect(readPanelChoice(write({ enabled: ["gcal"] }))).toEqual({ state: "chosen", ids: ["gcal"], consent: {}, permissions: NONE });
    expect(readPanelChoice(write({ enabled: [] }))).toEqual({ state: "chosen", ids: [], consent: {}, permissions: NONE });
    // Unlike at startup, where this means "nothing was decided": a running
    // server has a current set to keep.
    expect(readPanelChoice(write("{ half writ"))).toEqual({ state: "unreadable" });
    expect(readPanelChoice(write({ enabled: 7 }))).toEqual({ state: "unreadable" });
    expect(readPanelChoice(write("null"))).toEqual({ state: "unreadable" });
  });
});

describe("reading third-party consent", () => {
  const consent = { padel: { padel_roster: ["names"], padel_lookup: ["email addresses", "names"] } };

  it("reads what the panel recorded, next to the choice", () => {
    const choice = readPanelChoice(write({ enabled: ["padel"], thirdPartyConsent: consent }));

    expect(choice).toEqual({ state: "chosen", ids: ["padel"], consent, permissions: NONE });
    expect(readThirdPartyConsent(write({ enabled: ["padel"], thirdPartyConsent: consent }))).toEqual(consent);
  });

  it("means no consent when the key, the file or the choice is missing", () => {
    expect(readThirdPartyConsent(write({ enabled: ["padel"] }))).toEqual({});
    expect(readThirdPartyConsent(join(dir, "absent.json"))).toEqual({});
    expect(readThirdPartyConsent(write("{ not json"))).toEqual({});
  });

  it("drops malformed entries instead of failing or granting them", () => {
    expect(readThirdPartyConsent(write({ enabled: ["padel"], thirdPartyConsent: { padel: { roster: ["names", 7], lookup: ["names"] } } }))).toEqual({
      padel: { lookup: ["names"] },
    });
    // The id check is the shared parser's; the full cases live with it, in core.
    expect(readThirdPartyConsent(write({ enabled: ["padel"], thirdPartyConsent: { "../x": { roster: ["names"] } } }))).toEqual({});
  });

  it("keeps serving the modules when the consent is malformed", () => {
    expect(readPanelChoice(write({ enabled: ["padel"], thirdPartyConsent: 5 }))).toEqual({
      state: "chosen",
      ids: ["padel"],
      consent: {},
      permissions: NONE,
    });
  });
});

describe("reading the external MCP servers", () => {
  const stdio = { transport: "stdio", package: "@dokploy/mcp", version: "1.2.3", enabled: true, tools: { "project-all": true } };

  it("reads the servers the panel wrote", () => {
    const read = readMcpServers(write({ enabled: [], mcpServers: { dokploy: stdio } }));
    expect(read?.errors).toEqual([]);
    expect(read?.servers["dokploy"]).toMatchObject({ transport: "stdio", package: "@dokploy/mcp", enabled: true, tools: { "project-all": true } });
  });

  it("means none when the file or the key is absent", () => {
    expect(readMcpServers(join(dir, "absent.json"))).toEqual({ servers: {}, errors: [] });
    expect(readMcpServers(write({ enabled: [] }))).toEqual({ servers: {}, errors: [] });
  });

  it("is undefined for a file it cannot read, so a running server changes nothing", () => {
    expect(readMcpServers(write("{ half writ"))).toBeUndefined();
    expect(readMcpServers(write({ enabled: 7 }))).toBeUndefined();
  });

  it("leaves an entry that does not parse out and names it", () => {
    const read = readMcpServers(write({ enabled: [], mcpServers: { good: stdio, bad: { transport: "stdio", version: "^1.0.0" } } }));
    expect(Object.keys(read?.servers ?? {})).toEqual(["good"]);
    expect(read?.errors.map((e) => e.id)).toEqual(["bad"]);
  });
});

describe("reading the permissions", () => {
  const rules = { wallapop: { deny: [{ tool: "search_listings" }], allowWrites: [{ tool: "add_favorite", account: "@primary" }] } };

  it("reads them from the same file as the choice", () => {
    const choice = readPanelChoice(write({ enabled: ["wallapop"], permissions: rules }));

    expect(choice.state === "chosen" && choice.permissions.problems).toEqual([]);
    expect(choice.state === "chosen" && choice.permissions.policy.connectors.get("wallapop")).toMatchObject({
      unreadable: false,
      deny: [{ tool: "search_listings" }],
    });
  });

  it("keeps serving the modules when the permissions are malformed, and denies instead", () => {
    const choice = readPanelChoice(write({ enabled: ["wallapop"], permissions: 5 }));

    expect(choice).toMatchObject({ state: "chosen", ids: ["wallapop"], permissions: { policy: { denyAll: true } } });
  });

  it("means no policy for a missing file and for a file without the key", () => {
    expect(readPermissions(join(dir, "absent.json")).policy).toBe(NO_PERMISSIONS);
    expect(readPermissions(write({ enabled: ["wallapop"] })).policy).toBe(NO_PERMISSIONS);
  });

  it("starts denying every connector, and saying why, when the file exists and cannot be read", () => {
    for (const content of ["{ half writ", { enabled: 7 }, "null"]) {
      const path = write(content);
      const { policy, problems } = readPermissions(path);

      expect(policy.denyAll, JSON.stringify(content)).toBe(true);
      expect(problems).toEqual([{ path, reason: expect.stringContaining("no connector tool is served") }]);
    }
  });

  it("says a restart is needed when the file is only read once", () => {
    const path = write("{ half");

    expect(readPermissions(path).problems[0]?.reason).toContain("restart");
    expect(permissionsAtStartup(readPanelChoice(path), path).problems[0]?.reason).not.toContain("restart");
  });

  it("is decided by the same function for a server that read the choice itself", () => {
    expect(permissionsAtStartup({ state: "none" }).policy).toBe(NO_PERMISSIONS);
    expect(permissionsAtStartup({ state: "unreadable" }, "/x/panel.json").policy.denyAll).toBe(true);
  });
});
