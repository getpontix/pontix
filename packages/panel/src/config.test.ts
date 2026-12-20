import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigUnreadableError, changePermissions, consentState, forgetAccountGrants, inspectConfig, readConfig, setConsent, toggle, writeConfig } from "./config.js";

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

describe("permissions in the panel config", () => {
  const permissions = {
    wallapop: {
      deny: [{ access: "write", account: "work" }],
      allowWrites: [{ tool: "add_favorite", account: "work", confirmedAt: "2026-12-16T10:00:00.000Z" }],
    },
  };

  it("survive every write this panel makes today, byte for byte", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: ["wallapop"], permissions }));

    writeConfig(path, toggle(readConfig(path), "gcal", true));
    writeConfig(path, setConsent(readConfig(path), "infojobs", "search_offers", ["a"]));
    writeConfig(path, toggle(readConfig(path), "gcal", false));

    expect(JSON.parse(readFileSync(path, "utf8")).permissions).toEqual(permissions);
  });

  it("survive when they do not parse: a write never repairs or drops what it did not read", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: [], permissions: "nonsense" }));

    writeConfig(path, toggle(readConfig(path), "gcal", true));

    expect(JSON.parse(readFileSync(path, "utf8")).permissions).toBe("nonsense");
  });

  it("are replaced, or removed, only by a caller that says so", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: [], permissions }));

    writeConfig(path, readConfig(path), { permissions: { wallapop: { deny: [{}] } } });
    expect(JSON.parse(readFileSync(path, "utf8")).permissions).toEqual({ wallapop: { deny: [{}] } });

    writeConfig(path, readConfig(path), { permissions: undefined });
    expect(JSON.parse(readFileSync(path, "utf8"))).not.toHaveProperty("permissions");
  });
});

describe("forgetting an account's write grants", () => {
  const raw = {
    wallapop: {
      deny: [{ account: "work" }],
      allowWrites: [
        { tool: "add_favorite", account: "work" },
        { tool: "add_favorite", account: "home" },
      ],
    },
  };

  it("drops only that account's grants and keeps the denies and the other keys", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: ["wallapop"], theme: "dark", permissions: raw }));

    forgetAccountGrants(path, "wallapop", "work");

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      enabled: ["wallapop"],
      theme: "dark",
      permissions: { wallapop: { deny: [{ account: "work" }], allowWrites: [{ tool: "add_favorite", account: "home" }] } },
    });
  });

  it("writes nothing when there is nothing to drop, so a file without permissions is never touched", () => {
    const path = join(dir, "panel.json");
    const text = '{"enabled":["a"],  "theme":"dark"}';
    writeFileSync(path, text);

    forgetAccountGrants(path, "wallapop", "work");
    forgetAccountGrants(join(dir, "absent.json"), "wallapop", "work");

    expect(readFileSync(path, "utf8")).toBe(text);
    expect(readdirSync(dir)).toEqual(["panel.json"]);
  });

  it("refuses, and leaves the file alone, when it cannot be read", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, "{ half writ");

    expect(() => forgetAccountGrants(path, "wallapop", "work")).toThrow(ConfigUnreadableError);
    expect(readFileSync(path, "utf8")).toBe("{ half writ");
  });
});

const SERVER = {
  transport: "stdio",
  package: "@dokploy/mcp",
  version: "1.2.3",
  env: { DOKPLOY_API_KEY: { secret: "mcp.dokploy.DOKPLOY_API_KEY" } },
  enabled: true,
  tools: { "project-all": true },
} as const;

describe("MCP servers in the panel config", () => {
  it("round-trips, and the file holds the reference, not a value", () => {
    const path = join(dir, "panel.json");
    const config = { enabled: ["fuel"], mcpServers: { dokploy: SERVER } };

    writeConfig(path, config);

    expect(readConfig(path)).toEqual(config);
    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers.dokploy.env.DOKPLOY_API_KEY).toEqual({
      secret: "mcp.dokploy.DOKPLOY_API_KEY",
    });
  });

  it("round-trips an http server's oauth block", () => {
    const path = join(dir, "panel.json");
    const remote = {
      transport: "http",
      url: "https://mcp.example.com/mcp",
      headers: {},
      oauth: { scope: "read write", clientId: "abc", clientSecret: { secret: "mcp.remote.oauth_client_secret" } },
      enabled: false,
      tools: {},
    } as const;

    writeConfig(path, { enabled: [], mcpServers: { remote } });

    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers.remote.oauth).toEqual(remote.oauth);
    expect(readConfig(path).mcpServers).toEqual({ remote });
  });

  it("keeps the other keys while it rewrites this one", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: [], futureKey: { a: 1 }, mcpServers: { dokploy: SERVER } }));

    writeConfig(path, { enabled: ["fuel"], mcpServers: readConfig(path).mcpServers! });

    const document = JSON.parse(readFileSync(path, "utf8"));
    expect(document.futureKey).toEqual({ a: 1 });
    expect(document.enabled).toEqual(["fuel"]);
    expect(Object.keys(document.mcpServers)).toEqual(["dokploy"]);
  });

  it("omits the key when there are none", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: [], mcpServers: { dokploy: SERVER } }));

    writeConfig(path, { enabled: [], mcpServers: {} });

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ enabled: [] });
  });

  it("leaves the servers alone when a write does not name them", () => {
    const path = join(dir, "panel.json");
    const loose = { ...SERVER, version: "latest" };
    writeFileSync(path, JSON.stringify({ enabled: [], mcpServers: { dokploy: SERVER, loose } }));

    writeConfig(path, toggle(readConfig(path), "fuel", true));
    writeConfig(path, { enabled: ["fuel"] });

    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({ dokploy: SERVER, loose });
  });

  it("carries an entry it could not parse through a write that names the others", () => {
    const path = join(dir, "panel.json");
    const loose = { ...SERVER, version: "latest" };
    writeFileSync(path, JSON.stringify({ enabled: [], mcpServers: { dokploy: SERVER, loose } }));

    writeConfig(path, { enabled: [], mcpServers: {} });

    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({ loose });
  });

  it("deletes an entry it could not parse only when the caller names it", () => {
    const path = join(dir, "panel.json");
    const loose = { ...SERVER, version: "latest" };
    const other = { ...SERVER, version: "banana" };
    writeFileSync(path, JSON.stringify({ enabled: [], mcpServers: { dokploy: SERVER, loose, other } }));

    writeConfig(path, { enabled: [], mcpServers: readConfig(path).mcpServers! }, { dropMcpServers: ["loose"] });

    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({ dokploy: SERVER, other });
  });

  it("drops the whole key when the last unparseable entry is deleted", () => {
    const path = join(dir, "panel.json");
    writeFileSync(path, JSON.stringify({ enabled: [], mcpServers: { loose: { transport: "ftp" } } }));

    writeConfig(path, { enabled: [], mcpServers: {} }, { dropMcpServers: ["loose"] });

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ enabled: [] });
  });

  it("drops a bad entry on read and still reads the file as ok", () => {
    const path = join(dir, "panel.json");
    writeFileSync(
      path,
      JSON.stringify({ enabled: ["fuel"], mcpServers: { dokploy: SERVER, loose: { ...SERVER, version: "latest" }, pontix: SERVER } }),
    );

    const read = inspectConfig(path);

    expect(read.state).toBe("ok");
    expect(read.config.enabled).toEqual(["fuel"]);
    expect(Object.keys(read.config.mcpServers ?? {})).toEqual(["dokploy"]);
  });
});

describe("telling a missing file from an unreadable one", () => {
  const path = () => join(dir, "panel.json");

  it("reports a file that is not there as missing, and empty", () => {
    expect(inspectConfig(path())).toMatchObject({ state: "missing", config: { enabled: [] } });
  });

  it("reports a well-formed file as ok", () => {
    writeFileSync(path(), JSON.stringify({ enabled: ["gcal"] }));

    expect(inspectConfig(path())).toMatchObject({ state: "ok", config: { enabled: ["gcal"] } });
  });

  it.each([
    ["not JSON", "{ nope"],
    ["empty", ""],
    ["JSON that is not an object", "42"],
    ["null", "null"],
    ["an array", '["gcal"]'],
    ["enabled that is not a list", '{"enabled":"gcal"}'],
    ["enabled that is null", '{"enabled":null}'],
  ])("reports %s as unreadable, and reads it as empty", (_name, content) => {
    writeFileSync(path(), content);

    expect(inspectConfig(path()).state).toBe("unreadable");
    expect(readConfig(path())).toEqual({ enabled: [] });
  });

  it("reports a path that cannot be read as a file as unreadable", () => {
    mkdirSync(path());

    expect(inspectConfig(path()).state).toBe("unreadable");
  });

  it("reads an object without enabled as ok, keeping its consent", () => {
    writeFileSync(path(), JSON.stringify({ thirdPartyConsent: { infojobs: { search_offers: ["offer text"] } } }));

    expect(inspectConfig(path()).state).toBe("ok");
    expect(readConfig(path())).toEqual({ enabled: [], thirdPartyConsent: { infojobs: { search_offers: ["offer text"] } } });
  });

  it("does not drop that consent when a module is switched on", () => {
    writeFileSync(path(), JSON.stringify({ thirdPartyConsent: { infojobs: { search_offers: ["offer text"] } } }));

    writeConfig(path(), toggle(readConfig(path()), "gcal", true));

    expect(JSON.parse(readFileSync(path(), "utf8"))).toEqual({
      enabled: ["gcal"],
      thirdPartyConsent: { infojobs: { search_offers: ["offer text"] } },
    });
  });

  it.each(["{ nope", "[1]", '{"enabled":"gcal","theme":"dark"}'])("refuses to write over %s and leaves its bytes alone", (content) => {
    writeFileSync(path(), content);

    expect(() => writeConfig(path(), { enabled: ["gcal"] })).toThrow(ConfigUnreadableError);

    expect(readFileSync(path(), "utf8")).toBe(content);
    expect(readdirSync(dir)).toEqual(["panel.json"]);
  });

  it("still writes when the file is missing, and keeps keys it does not own when it is ok", () => {
    writeConfig(path(), { enabled: ["a"] });
    writeFileSync(path(), JSON.stringify({ enabled: ["a"], theme: "dark" }));

    writeConfig(path(), { enabled: ["b"] });

    expect(JSON.parse(readFileSync(path(), "utf8"))).toEqual({ enabled: ["b"], theme: "dark" });
  });
});

describe("changePermissions", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pontix-config-perm-"));
    path = join(dir, "panel.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the edit and carries every other key through", () => {
    writeFileSync(path, JSON.stringify({ enabled: ["a"], thirdPartyConsent: { a: { t: ["names"] } }, future: 1 }));

    const result = changePermissions(path, "a", { op: "addDeny", rule: { access: "write" } });

    expect(result).toMatchObject({ ok: true, changed: true });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      enabled: ["a"],
      thirdPartyConsent: { a: { t: ["names"] } },
      future: 1,
      permissions: { a: { deny: [{ access: "write" }] } },
    });
    expect(readConfig(path).permissions).toEqual({ a: { deny: [{ access: "write" }] } });
  });

  it("writes nothing for an edit that changes nothing or cannot be done", () => {
    writeFileSync(path, JSON.stringify({ enabled: [], permissions: { a: { deny: [{ access: "write" }] }, b: { deny: 1 } } }));
    const before = readFileSync(path, "utf8");

    expect(changePermissions(path, "a", { op: "addDeny", rule: { access: "write" } })).toMatchObject({ ok: true, changed: false });
    expect(changePermissions(path, "a", { op: "removeDeny", rule: { access: "read" } })).toEqual({ ok: false, reason: "missing" });
    expect(changePermissions(path, "b", { op: "addDeny", rule: { access: "read" } })).toEqual({ ok: false, reason: "unreadable" });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("throws, and writes nothing, for a file that cannot be read", () => {
    writeFileSync(path, "{nope");
    expect(() => changePermissions(path, "a", { op: "addDeny", rule: {} })).toThrow(ConfigUnreadableError);
    expect(readFileSync(path, "utf8")).toBe("{nope");
  });

  it("keeps the permissions through an ordinary write", () => {
    writeFileSync(path, JSON.stringify({ enabled: [], permissions: { a: { deny: [{ tool: "x" }] } } }));
    writeConfig(path, toggle(readConfig(path), "a", true));
    expect(JSON.parse(readFileSync(path, "utf8")).permissions).toEqual({ a: { deny: [{ tool: "x" }] } });
  });
});
