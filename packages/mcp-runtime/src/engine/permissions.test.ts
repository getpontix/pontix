import {
  DENY_EVERYTHING,
  NO_PERMISSIONS,
  PontixError,
  TtlCache,
  defineAdapter,
  defineTool,
  parsePermissions,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type PermissionPolicy,
} from "@pontix/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildTools, refusal, type AccountsPort, type CallRecord, type EngineTool, type PermissionOptions, type ToolOrigin } from "./index.js";

/**
 * The control panel's rules, decided by the one function that also decides the
 * flags and the consent. A policy is given as the file would hold it, through
 * the parser, so these tests read like the file.
 */
const policy = (permissions: unknown): PermissionPolicy => parsePermissions(permissions).policy;
const withRules = (permissions: unknown, extra: PermissionOptions = {}): PermissionOptions => ({ permissions: policy(permissions), ...extra });

const empty = z.object({});
const tool = (name: string, readOnly: boolean, thirdPartyData?: string[]) =>
  defineTool<AdapterSession, typeof empty>({
    name,
    description: name,
    input: empty,
    readOnly,
    ...(thirdPartyData === undefined ? {} : { thirdPartyData }),
    async execute(session) {
      return { ran: name, as: (session as unknown as { who: string }).who };
    },
  });

const probe = defineAdapter<AdapterSession>({
  id: "probe",
  displayName: "Probe",
  homepage: "https://example.test",
  sourceKind: "private_api",
  category: "other",
  credentials: { fields: [] },
  tools: [tool("look", true), tool("send", false), tool("people", true, ["names"]), tool("leak", false, ["names"])] as never,
  async createSession() {
    throw new Error("never");
  },
}) as unknown as Adapter<AdapterSession>;

/** The first name is the primary. `names` is read each time, so a test can add an account while the engine holds the tool. */
function accountsOf(names: string[], bound = names[0] as string, legacy = false): AccountsPort {
  const runtimes = new Map<string, ReturnType<AccountsPort["resolve"]>["runtime"]>();
  const runtime = (name: string) => {
    let found = runtimes.get(name);
    if (found === undefined) {
      const caches = new Map<string, TtlCache<unknown>>();
      found = {
        borrow: () => ({
          session: { who: name, async healthcheck() {}, async close() {} } as unknown as AdapterSession,
          context: {} as AdapterContext,
          done() {},
        }),
        cacheFor: (key, ttl) => caches.get(key) ?? (caches.set(key, new TtlCache<unknown>(ttl)), caches.get(key) as TtlCache<unknown>),
      };
      runtimes.set(name, found);
    }
    return found;
  };
  return {
    names: () => names,
    primary: () => names[0] as string,
    boundPrimary: () => bound,
    boundLegacyPrimary: () => legacy,
    resolve(account) {
      const name = account === undefined ? (names[0] as string) : account === "default" && legacy ? (names[0] as string) : account;
      if (!names.includes(name)) throw new PontixError("invalid_input", `Unknown account "${name}".`);
      return { runtime: runtime(name), name, primary: name === names[0] };
    },
  };
}

function engine(options: PermissionOptions, names = ["principal"], bound?: string, legacy = false) {
  const events: CallRecord[] = [];
  const accounts = accountsOf(names, bound, legacy);
  const built = buildTools(probe, accounts, options, { record: (event) => events.push(event) });
  const served = new Map<string, EngineTool>();
  const skipped = new Map<string, unknown>();
  for (const entry of built) {
    if (entry.kind === "served") served.set(entry.tool.name, entry.tool);
    else skipped.set(entry.name, entry.refusal);
  }
  return { served, skipped, events, names, accounts };
}

const origin = (toolName: string): ToolOrigin => ({ moduleId: "probe", qualifiedName: `probe_${toolName}`, toolName });
const READ = { readOnly: true };
const WRITE = { readOnly: false };

describe("a deny rule, listing", () => {
  it("hides a tool a rule without an account covers, and lists the rest", () => {
    const { served } = engine(withRules({ probe: { deny: [{ tool: "look" }] } }, { allowWrites: true, allowThirdPartyData: true }));

    expect([...served.keys()].sort()).toEqual(["probe_leak", "probe_people", "probe_send"]);
  });

  it("takes the tool's prefixed name too in a deny, but not in a grant", () => {
    const listed = (permissions: unknown) =>
      buildTools(probe, accountsOf(["principal"]), withRules(permissions)).flatMap((entry) => (entry.kind === "served" ? [entry.tool.toolName] : []));

    expect(listed({ probe: { deny: [{ tool: "probe_look" }] } })).not.toContain("look");
    expect(listed({ probe: { allowWrites: [{ tool: "probe_send", account: "@primary" }] } })).not.toContain("send");
    expect(listed({ probe: { allowWrites: [{ tool: "send", account: "@primary" }] } })).toEqual(expect.arrayContaining(["look", "send"]));
  });

  it("hides every tool of an access class", () => {
    const options = { allowWrites: true, allowThirdPartyData: true };
    expect([...engine(withRules({ probe: { deny: [{ access: "write" }] } }, options)).served.keys()].sort()).toEqual(["probe_look", "probe_people"]);
    expect([...engine(withRules({ probe: { deny: [{ access: "read" }] } }, options)).served.keys()].sort()).toEqual(["probe_leak", "probe_send"]);
    // `third_party` is a second class a tool can have next to read or write.
    expect([...engine(withRules({ probe: { deny: [{ access: "third_party" }] } }, options)).served.keys()].sort()).toEqual(["probe_look", "probe_send"]);
  });

  it("combines the fields of one rule with AND", () => {
    const { served } = engine(withRules({ probe: { deny: [{ access: "write", tool: "look" }] } }, { allowWrites: true }));

    // `look` is not a write, so the rule matches nothing.
    expect(served.has("probe_look")).toBe(true);
    expect(served.has("probe_send")).toBe(true);
  });

  it("denies the whole connector with an empty rule, and leaves other connectors alone", () => {
    expect(engine(withRules({ probe: { deny: [{}] } })).served.size).toBe(0);
    expect(engine(withRules({ other: { deny: [{}] } })).served.size).toBe(1);
  });

  it("does not hide a tool for a rule about an account: the account is not known when listing, and accounts come and go", () => {
    const { served } = engine(withRules({ probe: { deny: [{ account: "@primary" }, { tool: "look", account: "work" }] } }), ["principal"]);

    expect(served.has("probe_look")).toBe(true);
  });

  it("reports the skipped tool as denied", () => {
    const { skipped } = engine(withRules({ probe: { deny: [{ tool: "look" }] } }));

    expect(skipped.get("probe_look")).toEqual({ gate: "denied", reason: "rule" });
  });
});

describe("precedence", () => {
  const O = origin("send");

  it("a deny wins over the --allow-writes flag, over a bare true and over a panel grant", () => {
    const deny = { deny: [{ tool: "send" }] };
    expect(refusal(WRITE, O, withRules({ probe: deny }, { allowWrites: true }))).toEqual({ gate: "denied", reason: "rule" });
    expect(refusal(WRITE, O, withRules({ probe: deny }, { allowWrites: ["probe"] }))).toEqual({ gate: "denied", reason: "rule" });
    expect(refusal(WRITE, O, withRules({ probe: { ...deny, allowWrites: [{ tool: "send", account: "@primary" }] } }))).toEqual({ gate: "denied", reason: "rule" });
  });

  it("a deny wins over third-party consent and over allowThirdPartyData", () => {
    const people = origin("people");
    const shape = { readOnly: true, thirdPartyData: ["names"] };
    const deny = { probe: { deny: [{ tool: "people" }] } };
    expect(refusal(shape, people, withRules(deny, { thirdPartyConsent: { probe: { people: ["names"] } } }))).toEqual({ gate: "denied", reason: "rule" });
    expect(refusal(shape, people, withRules(deny, { allowThirdPartyData: true }))).toEqual({ gate: "denied", reason: "rule" });
  });

  it("a panel grant opens the write gate but not the third-party one", () => {
    const leak = origin("leak");
    const shape = { readOnly: false, thirdPartyData: ["names"] };
    const grant = withRules({ probe: { allowWrites: [{ tool: "leak", account: "@primary" }] } });

    expect(refusal(shape, leak, grant)).toEqual({ gate: "third_party_data", returns: ["names"] });
    expect(refusal(shape, leak, { ...grant, thirdPartyConsent: { probe: { leak: ["names"] } } })).toBeUndefined();
  });

  it("a write tool opened only by a panel grant is listed, and one with no grant is not", () => {
    const { served, skipped } = engine(withRules({ probe: { allowWrites: [{ tool: "send", account: "work" }] } }), ["principal", "work"]);

    expect(served.has("probe_send")).toBe(true);
    expect(skipped.get("probe_leak")).toEqual({ gate: "writes", granted: "nothing" });
  });
});

describe("a call", () => {
  it("is refused when a deny covers its account, says the operator blocked it and names the tool and the account", async () => {
    const world = engine(withRules({ probe: { deny: [{ account: "work" }] } }), ["principal", "work"]);
    const look = world.served.get("probe_look") as EngineTool;

    const result = await look.invoke({ account: "work" });

    expect(result).toEqual({
      ok: false,
      error: { code: "not_supported" },
      message: '[not_supported] The operator blocked probe_look for account "work" in the control panel.',
      reason: "blocked",
    });
    expect(world.events).toMatchObject([{ tool: "probe_look", account: "work", outcome: "error", code: "not_supported" }]);
    // The other account is untouched.
    expect(await look.invoke({})).toMatchObject({ ok: true, account: "principal" });
  });

  it("never carries an input value into the refusal", async () => {
    const live: { permissions: PermissionPolicy | undefined } = { permissions: undefined };
    const look = engine(live).served.get("probe_look") as EngineTool;
    live.permissions = policy({ probe: { deny: [{}] } });

    // Past validation, as a host that already parsed would call it.
    const result = await look.invokeParsed({ note: "hunter2" });

    expect(result).toMatchObject({ ok: false, error: { code: "not_supported" } });
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("opens a write on the account a panel grant names and no other", async () => {
    const world = engine(withRules({ probe: { allowWrites: [{ tool: "send", account: "work" }] } }), ["principal", "work"]);
    const send = world.served.get("probe_send") as EngineTool;

    expect(await send.invoke({ account: "work" })).toMatchObject({ ok: true, account: "work" });
    const refused = await send.invoke({});
    expect(refused).toMatchObject({ ok: false, error: { code: "not_supported" } });
    // The text is the one that always said it, unchanged.
    expect((refused as { message: string }).message).toContain('Writes are not enabled for account "principal" of probe.');
  });

  it("opens a write for the flag and for a panel grant together, each for its own account", async () => {
    const world = engine(
      withRules({ probe: { allowWrites: [{ tool: "send", account: "@primary" }] } }, { allowWrites: ["probe:work"] }),
      ["principal", "work"],
    );
    const send = world.served.get("probe_send") as EngineTool;

    expect(await send.invoke({})).toMatchObject({ ok: true, account: "principal" });
    expect(await send.invoke({ account: "work" })).toMatchObject({ ok: true, account: "work" });
  });

  it("is refused again when a panel grant is withdrawn after the tool was listed", async () => {
    const live: { permissions: PermissionPolicy | undefined } = {
      permissions: policy({ probe: { allowWrites: [{ tool: "send", account: "@primary" }] } }),
    };
    const send = engine(live).served.get("probe_send") as EngineTool;
    expect(await send.invoke({})).toMatchObject({ ok: true });

    live.permissions = NO_PERMISSIONS;

    expect(await send.invoke({})).toMatchObject({ ok: false, error: { code: "not_supported" } });
  });

  it("sees a deny added after the tool was listed, through the handle it already holds", async () => {
    const live: { permissions: PermissionPolicy | undefined } = { permissions: undefined };
    const look = engine(live).served.get("probe_look") as EngineTool;
    expect(await look.invoke({})).toMatchObject({ ok: true });

    live.permissions = policy({ probe: { deny: [{ tool: "look" }] } });

    expect(await look.invoke({})).toMatchObject({ ok: false, message: expect.stringContaining("blocked probe_look") });
  });

  it("is decided against a getter, never a copy", async () => {
    let current: PermissionPolicy | undefined;
    const options: PermissionOptions = { get permissions() { return current; } };
    const look = engine(options).served.get("probe_look") as EngineTool;

    current = DENY_EVERYTHING;
    expect(await look.invoke({})).toMatchObject({ ok: false });
    current = undefined;
    expect(await look.invoke({})).toMatchObject({ ok: true });
  });
});

describe("rules are bound to slots", () => {
  it("`@primary` follows the primary account whatever it is called", async () => {
    const options = withRules({ probe: { deny: [{ account: "@primary" }] } });
    for (const name of ["principal", "maria", "default"]) {
      const look = engine(options, [name, "work"]).served.get("probe_look") as EngineTool;
      expect(await look.invoke({}), name).toMatchObject({ ok: false });
      expect(await look.invoke({ account: "work" }), name).toMatchObject({ ok: true });
    }
  });

  it("a deny naming the primary by its current name reaches the primary too, which is the safe side", async () => {
    // The primary is called `work`, and so is no other account. A hand-written deny says `work`.
    const look = engine(withRules({ probe: { deny: [{ account: "work" }] } }), ["work", "home"]).served.get("probe_look") as EngineTool;

    expect(await look.invoke({})).toMatchObject({ ok: false });
    expect(await look.invoke({ account: "home" })).toMatchObject({ ok: true });
  });

  it("a deny by the primary's name does not survive a rename, where `@primary` does", async () => {
    const byName = withRules({ probe: { deny: [{ account: "principal" }] } });
    const renamed = engine(byName, ["maria", "home"]).served.get("probe_look") as EngineTool;
    expect(await renamed.invoke({})).toMatchObject({ ok: true });
  });

  it("a panel grant naming the primary by its name opens nothing: grants keep the strict slot match", async () => {
    const options = withRules({ probe: { allowWrites: [{ tool: "send", account: "principal" }, { tool: "send", account: "default" }] } });
    const { skipped, served } = engine(options, ["principal", "home"], "principal", true);

    // Listed because a grant names the tool, but the primary is not covered.
    const send = served.get("probe_send") as EngineTool;
    expect(skipped.has("probe_send")).toBe(false);
    expect(await send.invoke({})).toMatchObject({ ok: false, message: expect.stringContaining("Writes are not enabled") });
  });

  it("an account really called `default` is its own slot, not the primary", async () => {
    const options = withRules({ probe: { deny: [{ account: "default" }] } });
    const look = engine(options, ["principal", "default"]).served.get("probe_look") as EngineTool;

    expect(await look.invoke({})).toMatchObject({ ok: true, account: "principal" });
    expect(await look.invoke({ account: "default" })).toMatchObject({ ok: false });
  });

  it("a deny for `default` reaches the primary only where the legacy alias means the primary", async () => {
    const options = withRules({ probe: { deny: [{ account: "default" }] } });

    const legacy = engine(options, ["principal"], "default", true).served.get("probe_look") as EngineTool;
    expect(await legacy.invoke({})).toMatchObject({ ok: false });

    const plain = engine(options, ["principal"]).served.get("probe_look") as EngineTool;
    expect(await plain.invoke({})).toMatchObject({ ok: true });
  });

  it("a panel write grant for `@primary` still holds after the primary is renamed", async () => {
    const options = withRules({ probe: { allowWrites: [{ tool: "send", account: "@primary" }] } });
    for (const name of ["principal", "maria"]) {
      const send = engine(options, [name]).served.get("probe_send") as EngineTool;
      expect(await send.invoke({}), name).toMatchObject({ ok: true });
    }
  });

  it("a deny covers an account added after the tool was listed", async () => {
    const world = engine(withRules({ probe: { deny: [{ account: "work" }] } }), ["principal"]);
    const look = world.served.get("probe_look") as EngineTool;

    world.names.push("work");

    expect(await look.invoke({ account: "work" })).toMatchObject({ ok: false });
    expect(await look.invoke({})).toMatchObject({ ok: true });
  });
});

describe("failing closed", () => {
  it("a policy that denies everything serves no tool and refuses one that is held", async () => {
    expect(engine({ permissions: DENY_EVERYTHING }).served.size).toBe(0);

    const live: { permissions: PermissionPolicy | undefined } = { permissions: undefined };
    const held = engine(live).served.get("probe_look") as EngineTool;
    live.permissions = DENY_EVERYTHING;
    expect(await held.invoke({})).toMatchObject({ ok: false, error: { code: "not_supported" } });
  });

  it("a connector entry that did not parse denies that connector", () => {
    expect(engine(withRules({ probe: "nonsense" })).served.size).toBe(0);
    expect(engine(withRules({ probe: { deny: "x" } })).served.size).toBe(0);
    expect(engine(withRules({ probe: { deny: [{ tool: 3 }] } })).served.size).toBe(0);
  });

  it("says the rules could not be read, not that the operator blocked it, for every fail-closed case", async () => {
    for (const permissions of ["nonsense", { probe: "nonsense" }, { probe: { deny: "x" } }, { probe: { denny: [] } }]) {
      const { skipped } = engine(withRules(permissions));
      expect(skipped.get("probe_look"), JSON.stringify(permissions)).toEqual({ gate: "denied", reason: "unreadable" });
    }
    expect(engine({ permissions: DENY_EVERYTHING }).skipped.get("probe_look")).toEqual({ gate: "denied", reason: "unreadable" });

    const live: { permissions: PermissionPolicy | undefined } = { permissions: undefined };
    const held = engine(live).served.get("probe_look") as EngineTool;
    live.permissions = DENY_EVERYTHING;
    expect(await held.invoke({})).toEqual({
      ok: false,
      error: { code: "not_supported" },
      message: "[not_supported] probe_look is blocked because the permission rules for probe could not be read. Fix panel.json.",
      reason: "blocked",
    });
  });

  it("an allowWrites entry that did not parse grants nothing", () => {
    const { skipped } = engine(withRules({ probe: { allowWrites: [{ tool: "send" }, { tool: "send", account: "Bad Name" }, 7] } }));

    expect(skipped.get("probe_send")).toEqual({ gate: "writes", granted: "nothing" });
  });
});

describe("no rules", () => {
  it("decides exactly as before: the same refusals with and without an empty policy", () => {
    const shapes = [
      [READ, "look"],
      [WRITE, "send"],
      [{ readOnly: true, thirdPartyData: ["names"] }, "people"],
      [{ readOnly: false, thirdPartyData: ["names"] }, "leak"],
    ] as const;
    const optionSets: PermissionOptions[] = [
      {},
      { allowWrites: true },
      { allowWrites: ["probe"] },
      { allowWrites: ["other"] },
      { allowThirdPartyData: true },
      { thirdPartyConsent: { probe: { people: ["names"] } } },
    ];
    for (const options of optionSets) {
      for (const [shape, name] of shapes) {
        expect(refusal(shape, origin(name), { ...options, permissions: NO_PERMISSIONS })).toEqual(refusal(shape, origin(name), options));
        expect(refusal(shape, origin(name), { ...options, permissions: policy({}) })).toEqual(refusal(shape, origin(name), options));
      }
    }
  });
});
