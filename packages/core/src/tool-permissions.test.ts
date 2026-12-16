import { describe, expect, it } from "vitest";
import {
  DENY_EVERYTHING,
  NO_PERMISSIONS,
  denyMatches,
  dropAccountGrants,
  grantedBy,
  matchingGrants,
  onSlot,
  parseWriteGrant,
  writeGrantedFor,
  parsePermissions,
  permissionsKey,
  type ConnectorPermissions,
} from "./tool-permissions.js";

const connector = (value: unknown, id = "wallapop"): ConnectorPermissions | undefined =>
  parsePermissions({ [id]: value }).policy.connectors.get(id);

describe("parsePermissions", () => {
  it("reads the example of the design as it is", () => {
    const { policy, problems } = parsePermissions({
      wallapop: {
        deny: [{ access: "write", account: "work" }, { tool: "search_listings" }],
        allowWrites: [{ tool: "add_favorite", account: "@primary", confirmedAt: "2026-12-16T10:00:00.000Z" }],
      },
    });

    expect(problems).toEqual([]);
    expect(policy.denyAll).toBe(false);
    expect(policy.connectors.get("wallapop")).toEqual({
      unreadable: false,
      deny: [{ access: "write", account: "work" }, { tool: "search_listings" }],
      allowWrites: [{ tool: "add_favorite", account: "@primary", confirmedAt: "2026-12-16T10:00:00.000Z" }],
    });
  });

  it("means no policy when the key is absent", () => {
    expect(parsePermissions(undefined)).toEqual({ policy: NO_PERMISSIONS, problems: [] });
    expect(NO_PERMISSIONS.denyAll).toBe(false);
  });

  it("denies every connector when the value is not an object", () => {
    for (const value of [null, [], "x", 3, true, [{ wallapop: {} }]]) {
      const { policy, problems } = parsePermissions(value);
      expect(policy.denyAll, JSON.stringify(value)).toBe(true);
      expect(problems).toEqual([{ path: "permissions", reason: expect.stringContaining("denied") }]);
    }
  });

  it("denies a connector whose entry is not an object", () => {
    for (const value of [null, [], "x", 3]) {
      const { policy, problems } = parsePermissions({ wallapop: value });
      expect(policy.connectors.get("wallapop")?.unreadable, JSON.stringify(value)).toBe(true);
      expect(problems[0]?.path).toBe("permissions.wallapop");
    }
  });

  it("denies a connector whose deny is not a list", () => {
    expect(connector({ deny: {} })?.unreadable).toBe(true);
    expect(connector({ deny: "all" })?.unreadable).toBe(true);
  });

  it("denies a connector for each deny rule that does not parse, naming which", () => {
    const bad: unknown[] = [
      null,
      "write",
      [],
      { access: "execute" },
      { access: 1 },
      { tool: "" },
      { tool: 4 },
      { account: "" },
      { account: "Work" },
      { account: "default account" },
      { account: 3 },
      // An unknown key could narrow the rule; ignoring it would silently change what it means.
      { tool: "x", acount: "work" },
    ];
    for (const rule of bad) {
      const { policy, problems } = parsePermissions({ wallapop: { deny: [{ tool: "ok" }, rule] } });
      expect(policy.connectors.get("wallapop")?.unreadable, JSON.stringify(rule)).toBe(true);
      expect(problems).toEqual([{ path: "permissions.wallapop.deny[1]", reason: expect.stringContaining("denied") }]);
    }
  });

  it("accepts @primary and plain account names, and an empty rule", () => {
    expect(connector({ deny: [{ account: "@primary" }, { account: "work2" }, {}] })?.deny).toEqual([
      { account: "@primary" },
      { account: "work2" },
      {},
    ]);
  });

  it("grants nothing for an allowWrites that is not a list, keeping the denies", () => {
    const { policy, problems } = parsePermissions({ wallapop: { deny: [{ tool: "a" }], allowWrites: "all" } });

    expect(policy.connectors.get("wallapop")).toEqual({ unreadable: false, deny: [{ tool: "a" }], allowWrites: [] });
    expect(problems).toEqual([{ path: "permissions.wallapop.allowWrites", reason: expect.stringContaining("grants nothing") }]);
  });

  it("drops each allowWrites entry that does not parse and keeps the others", () => {
    const good = { tool: "add_favorite", account: "work" };
    const bad: unknown[] = [
      null,
      "add_favorite",
      {},
      { tool: "add_favorite" },
      { account: "work" },
      { tool: "", account: "work" },
      { tool: 1, account: "work" },
      { tool: "x", account: "" },
      { tool: "x", account: "Work" },
      { tool: "x", account: "*" },
      { tool: "x", account: "work", confirmedAt: 12 },
      // A typo of a key is not half read: the entry grants nothing.
      { tool: "x", account: "work", acount: "home" },
      { tool: "x", account: "work", note: "later key" },
    ];
    const { policy, problems } = parsePermissions({ wallapop: { allowWrites: [...bad, good] } });

    expect(policy.connectors.get("wallapop")?.allowWrites).toEqual([good]);
    expect(problems).toHaveLength(bad.length);
  });

  it("ignores a connector id that cannot be one, and says so", () => {
    const { policy, problems } = parsePermissions({ "../x": { deny: [{}] }, Wallapop: {}, wallapop: {} });

    expect([...policy.connectors.keys()]).toEqual(["wallapop"]);
    expect(problems.map((problem) => problem.path)).toEqual(["permissions.../x", "permissions.Wallapop"]);
  });

  it("does not find a prototype member for a connector called constructor", () => {
    expect(NO_PERMISSIONS.connectors.get("constructor")).toBeUndefined();
    expect(parsePermissions({ wallapop: {} }).policy.connectors.get("constructor")).toBeUndefined();
  });

  it("denies a connector that has an unknown key, such as a typo of deny, and says so", () => {
    const { policy, problems } = parsePermissions({ wallapop: { denny: [{ tool: "x" }], allowWrites: [{ tool: "a", account: "work" }] } });

    expect(policy.connectors.get("wallapop")).toEqual({ unreadable: true, deny: [], allowWrites: [] });
    expect(problems).toEqual([{ path: "permissions.wallapop.denny", reason: expect.stringContaining("denied") }]);
  });

  it("never puts a value from the file into a problem", () => {
    const { problems } = parsePermissions({ wallapop: { deny: [{ tool: "hunter2", acount: "hunter2" }], allowWrites: [{ tool: "hunter2", account: "hunter2 x" }] } });

    expect(JSON.stringify(problems)).not.toContain("hunter2");
  });
});

describe("permissionsKey", () => {
  it("is the same for the same policy whatever the key order of the connectors", () => {
    const a = parsePermissions({ a: { deny: [{}] }, b: { deny: [{ tool: "x" }] } }).policy;
    const b = parsePermissions({ b: { deny: [{ tool: "x" }] }, a: { deny: [{}] } }).policy;

    expect(permissionsKey(a)).toBe(permissionsKey(b));
  });

  it("tells a change of a rule, of a grant, of none and of deny-all apart", () => {
    const keys = [
      permissionsKey(NO_PERMISSIONS),
      permissionsKey(DENY_EVERYTHING),
      permissionsKey(parsePermissions({ a: { deny: [{ tool: "x" }] } }).policy),
      permissionsKey(parsePermissions({ a: { deny: [{ tool: "y" }] } }).policy),
      permissionsKey(parsePermissions({ a: { allowWrites: [{ tool: "x", account: "w" }] } }).policy),
      permissionsKey(parsePermissions({ a: { allowWrites: [{ tool: "x", account: "w", confirmedAt: "t" }] } }).policy),
    ];

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("dropAccountGrants", () => {
  const raw = {
    wallapop: {
      deny: [{ account: "work" }],
      allowWrites: [
        { tool: "a", account: "work" },
        { tool: "b", account: "home" },
        { tool: "c", account: "work" },
      ],
    },
    other: { allowWrites: [{ tool: "a", account: "work" }] },
  };

  it("drops that account's grants of that connector only, and keeps the denies", () => {
    expect(dropAccountGrants(raw, "wallapop", "work")).toEqual({
      wallapop: { deny: [{ account: "work" }], allowWrites: [{ tool: "b", account: "home" }] },
      other: { allowWrites: [{ tool: "a", account: "work" }] },
    });
  });

  it("drops the primary's with @primary", () => {
    const value = { wallapop: { allowWrites: [{ tool: "a", account: "@primary" }, { tool: "a", account: "work" }] } };

    expect(dropAccountGrants(value, "wallapop", "@primary")).toEqual({ wallapop: { allowWrites: [{ tool: "a", account: "work" }] } });
  });

  it("removes the list, and then an entry left empty, so the file keeps no trace", () => {
    expect(dropAccountGrants({ wallapop: { allowWrites: [{ tool: "a", account: "work" }] }, other: { deny: [{}] } }, "wallapop", "work")).toEqual({
      other: { deny: [{}] },
    });
    expect(dropAccountGrants({ wallapop: { allowWrites: [{ tool: "a", account: "work" }] } }, "wallapop", "work")).toBeUndefined();
  });

  it("returns the very same value when there is nothing to drop", () => {
    expect(dropAccountGrants(raw, "wallapop", "nobody")).toBe(raw);
    expect(dropAccountGrants(raw, "ghost", "work")).toBe(raw);
    expect(dropAccountGrants(undefined, "wallapop", "work")).toBeUndefined();
    for (const odd of [null, 5, "x", [], { wallapop: 5 }, { wallapop: { allowWrites: "x" } }]) {
      expect(dropAccountGrants(odd, "wallapop", "work")).toBe(odd);
    }
  });

  it("leaves an entry it cannot read alone rather than rewriting it", () => {
    const value = { wallapop: { allowWrites: [null, { tool: "a", account: "work" }, "junk"] } };

    expect(dropAccountGrants(value, "wallapop", "work")).toEqual({ wallapop: { allowWrites: [null, "junk"] } });
  });
});

describe("matching", () => {
  const names = { moduleId: "wallapop", qualifiedName: "wallapop_add_favorite", toolName: "add_favorite" };
  const write = { readOnly: false };
  const read = { readOnly: true };
  const work = { slot: "work", primaryName: "main", legacyPrimary: false };
  const primary = { slot: "", primaryName: "main", legacyPrimary: false };

  it("binds @primary to the empty slot and a name to a non-primary account of that name", () => {
    expect(onSlot("@primary", "")).toBe(true);
    expect(onSlot("@primary", "work")).toBe(false);
    expect(onSlot("work", "work")).toBe(true);
    expect(onSlot("work", "")).toBe(false);
  });

  it("matches a deny by access, tool (own or prefixed name) and account, all together", () => {
    expect(denyMatches({ access: "write" }, write, names, work)).toBe(true);
    expect(denyMatches({ access: "write" }, read, names, work)).toBe(false);
    expect(denyMatches({ access: "read" }, read, names, work)).toBe(true);
    expect(denyMatches({ access: "third_party" }, write, names, work)).toBe(false);
    expect(denyMatches({ access: "third_party" }, { readOnly: true, thirdPartyData: ["names"] }, names, work)).toBe(true);
    expect(denyMatches({ tool: "add_favorite" }, write, names, work)).toBe(true);
    expect(denyMatches({ tool: "wallapop_add_favorite" }, write, names, work)).toBe(true);
    expect(denyMatches({ tool: "add" }, write, names, work)).toBe(false);
    expect(denyMatches({}, read, names, work)).toBe(true);
    expect(denyMatches({ tool: "add_favorite", account: "work" }, write, names, work)).toBe(true);
    expect(denyMatches({ tool: "add_favorite", account: "other" }, write, names, work)).toBe(false);
  });

  it("lets an account rule say nothing about a listing, and a deny name the primary by its name", () => {
    expect(denyMatches({ account: "work" }, write, names, undefined)).toBe(false);
    expect(denyMatches({ account: "@primary" }, write, names, primary)).toBe(true);
    expect(denyMatches({ account: "main" }, write, names, primary)).toBe(true);
    expect(denyMatches({ account: "default" }, write, names, primary)).toBe(false);
    expect(denyMatches({ account: "default" }, write, names, { ...primary, legacyPrimary: true })).toBe(true);
    expect(denyMatches({ account: "main" }, write, names, work)).toBe(false);
  });

  it("finds a panel grant for one slot, or for any when none is known", () => {
    const rules = connector({ allowWrites: [{ tool: "add_favorite", account: "work" }] });
    expect(grantedBy(rules, names, "work")).toBe(true);
    expect(grantedBy(rules, names, "")).toBe(false);
    expect(grantedBy(rules, names, undefined)).toBe(true);
    expect(grantedBy(rules, { ...names, toolName: "other" }, "work")).toBe(false);
    expect(grantedBy(undefined, names, undefined)).toBe(false);
  });

  it("reads the --allow-writes flag by exact names and slots", () => {
    expect(writeGrantedFor(names, "", true, "main")).toBe(true);
    expect(writeGrantedFor(names, "", false, "main")).toBe(false);
    expect(writeGrantedFor(names, "work", ["wallapop:work"], "main")).toBe(true);
    expect(writeGrantedFor(names, "", ["wallapop:work"], "main")).toBe(false);
    expect(writeGrantedFor(names, "", ["wallapop:main"], "main")).toBe(true);
    expect(writeGrantedFor(names, "work", ["wallapop_add_favorite"], "main")).toBe(true);
    expect(writeGrantedFor(names, "work", ["wallapop_add"], "main")).toBe(false);
    expect(matchingGrants(names, ["wallapop:work", ":x"])).toEqual(["work"]);
    expect(parseWriteGrant("wallapop:")).toBeUndefined();
  });
});
