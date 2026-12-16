import {
  PontixError,
  TtlCache,
  defineAdapter,
  defineTool,
  parseApiTokenScope,
  parsePermissions,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type ApiTokenScope,
} from "@pontix/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  connectorCatalogue,
  restrictionFromScope,
  viewFor,
  type AccountRuntime,
  type AccountsPort,
  type CallRecord,
  type CatalogueTool,
  type PermissionOptions,
} from "./index.js";

/**
 * A caller's limits (an API token's scope) as the engine applies them: with the
 * account resolved, before a session is taken, and only ever narrowing.
 */
interface Probe extends AdapterSession {
  readonly who: string;
}

interface World {
  readonly ran: string[];
  readonly events: CallRecord[];
  borrowed: number;
}

const empty = z.object({});

function adapter(world: World): Adapter<AdapterSession> {
  const read = defineTool<Probe, typeof empty>({
    name: "read",
    description: "Reads.",
    input: empty,
    readOnly: true,
    async execute(session) {
      world.ran.push(`read:${session.who}`);
      return { as: session.who };
    },
  });
  const other = defineTool<Probe, typeof empty>({
    name: "other",
    description: "Reads something else.",
    input: empty,
    readOnly: true,
    async execute(session) {
      world.ran.push(`other:${session.who}`);
      return { as: session.who };
    },
  });
  const write = defineTool<Probe, typeof empty>({
    name: "write",
    description: "Writes.",
    input: empty,
    readOnly: false,
    async execute(session) {
      world.ran.push(`write:${session.who}`);
      return { as: session.who };
    },
  });
  // Has an `account` of its own, so it cannot be routed and runs on the primary.
  const fixed = defineTool<Probe, z.ZodTypeAny>({
    name: "fixed",
    description: "Runs on the primary.",
    input: z.object({ account: z.string() }),
    readOnly: true,
    async execute(session) {
      world.ran.push(`fixed:${session.who}`);
      return { as: session.who };
    },
  });
  return defineAdapter<Probe>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [] },
    tools: [read, other, write, fixed] as never,
    async createSession() {
      throw new Error("the engine never opens a session itself");
    },
  }) as unknown as Adapter<AdapterSession>;
}

function accountsOf(world: World, names: readonly string[]): AccountsPort {
  const runtimes = new Map<string, AccountRuntime>();
  for (const name of names) {
    const caches = new Map<string, TtlCache<unknown>>();
    runtimes.set(name, {
      borrow() {
        world.borrowed += 1;
        return { session: { who: name, async healthcheck() {}, async close() {} } as Probe, context: {} as AdapterContext, done() {} };
      },
      cacheFor(tool, ttlMs) {
        let cache = caches.get(tool);
        if (cache === undefined) caches.set(tool, (cache = new TtlCache<unknown>(ttlMs)));
        return cache;
      },
    });
  }
  const primary = names[0] as string;
  return {
    names: () => names,
    primary: () => primary,
    boundPrimary: () => primary,
    boundLegacyPrimary: () => false,
    resolve(account) {
      const name = account === undefined || account === "default" ? primary : account;
      const runtime = runtimes.get(name);
      if (runtime === undefined) {
        throw new PontixError("invalid_input", `Unknown account "${name}" for probe. Known accounts: ${names.join(", ")}.`);
      }
      return { runtime, name, primary: name === primary };
    },
  };
}

function setup(options: PermissionOptions = {}, names: readonly string[] = ["principal", "work", "home"]) {
  const world: World = { ran: [], events: [], borrowed: 0 };
  const accounts = accountsOf(world, names);
  const catalogue = connectorCatalogue(adapter(world), accounts, options, { record: (event) => world.events.push(event) });
  const find = (name: string): CatalogueTool => catalogue.find((tool) => tool.name === name) as CatalogueTool;
  return { world, find, catalogue };
}

const scope = (value: unknown): ApiTokenScope => parseApiTokenScope(value) as ApiTokenScope;
const as = (value: unknown) => ({ via: "rest" as const, tokenId: "t1", restriction: restrictionFromScope(scope(value)) });

describe("a restricted call", () => {
  it("refuses a tool outside the scope before taking a session, and records who asked", async () => {
    const { world, find } = setup();
    const result = await find("probe_other").invoke({}, as({ modules: { probe: { tools: ["read"] } } }));

    expect(result).toMatchObject({ ok: false, error: { code: "not_supported" }, reason: "token_scope" });
    expect(world.borrowed).toBe(0);
    expect(world.ran).toEqual([]);
    expect(world.events).toHaveLength(1);
    expect(world.events[0]).toMatchObject({ outcome: "error", via: "rest", tokenId: "t1", tool: "probe_other" });
  });

  it("never records the restriction itself", async () => {
    const { world, find } = setup();
    await find("probe_read").invoke({}, as({ modules: "*" }));
    expect(JSON.stringify(world.events)).not.toContain("restriction");
    expect(Object.keys(world.events[0] as object)).not.toContain("restriction");
  });

  it("runs a tool in scope on the primary by default", async () => {
    const { world, find } = setup();
    const result = await find("probe_read").invoke({}, as({ modules: { probe: { tools: ["read"] } } }));
    expect(result).toMatchObject({ ok: true, account: "principal" });
    expect(world.ran).toEqual(["read:principal"]);
  });

  it("refuses a write tool unless the token may write, and says why", async () => {
    const { world, find } = setup({ allowWrites: true });
    const refused = await find("probe_write").invoke({}, as({ modules: "*" }));
    expect(refused).toMatchObject({ ok: false, reason: "token_scope", message: expect.stringContaining("write access") });
    expect(world.borrowed).toBe(0);

    const allowed = await find("probe_write").invoke({}, as({ modules: "*", writes: true }));
    expect(allowed).toMatchObject({ ok: true });
  });

  it("does not open what the operator closed, whatever the token says", async () => {
    // Writes were never granted by the operator: the engine's own gate still says no.
    const closed = setup({}).catalogue.find((tool) => tool.name === "probe_write");
    expect(closed).toBeUndefined();

    // A deny rule written for one account.
    const { policy } = parsePermissions({ probe: { deny: [{ tool: "read", account: "work" }] } });
    const { find, world } = setup({ permissions: policy });
    const result = await find("probe_read").invoke({ account: "work" }, as({ modules: "*", writes: true }));
    expect(result).toMatchObject({ ok: false, reason: "blocked" });
    expect(world.borrowed).toBe(0);
  });
});

describe("accounts", () => {
  const onlyWork = { modules: { probe: { accounts: ["work"] } } };

  it("runs on the named account when it is in scope", async () => {
    const { world, find } = setup();
    expect(await find("probe_read").invoke({ account: "work" }, as(onlyWork))).toMatchObject({ ok: true, account: "work" });
    expect(world.ran).toEqual(["read:work"]);
  });

  it("answers the same for an account out of scope, one that does not exist and the primary left out", async () => {
    const { world, find } = setup();
    const answers = [
      await find("probe_read").invoke({ account: "home" }, as(onlyWork)),
      await find("probe_read").invoke({ account: "ghost" }, as(onlyWork)),
      await find("probe_read").invoke({}, as(onlyWork)),
      await find("probe_read").invoke({ account: "principal" }, as(onlyWork)),
    ];
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]).toMatchObject({ ok: false, reason: "token_scope" });
    const text = JSON.stringify(answers[0]);
    for (const name of ["home", "ghost", "principal", "Known accounts"]) expect(text).not.toContain(name);
    expect(world.borrowed).toBe(0);
  });

  it("tells a token with no account limit about unknown accounts as before", async () => {
    const { find } = setup();
    const result = await find("probe_read").invoke({ account: "ghost" }, as({ modules: "*" }));
    expect(result).toMatchObject({ ok: false, reason: "unknown_account" });
  });

  it("means the primary by @primary whatever it is called, and by its name or default", async () => {
    const primary = as({ modules: { probe: { accounts: ["@primary"] } } });
    for (const names of [["principal", "work"], ["main", "work"]]) {
      const { world, find } = setup({}, names);
      expect(await find("probe_read").invoke({}, primary)).toMatchObject({ ok: true, account: names[0] });
      expect(await find("probe_read").invoke({ account: "default" }, primary)).toMatchObject({ ok: true, account: names[0] });
      expect(await find("probe_read").invoke({ account: names[0] }, primary)).toMatchObject({ ok: true });
      expect(await find("probe_read").invoke({ account: "work" }, primary)).toMatchObject({ ok: false, reason: "token_scope" });
      expect(world.ran).toHaveLength(3);
    }
  });

  it("does not take a named account's slot for the primary", async () => {
    // A rule naming the primary's current name matches nothing: only @primary does.
    const { find } = setup();
    expect(await find("probe_read").invoke({}, as({ modules: { probe: { accounts: ["principal"] } } }))).toMatchObject({
      ok: false,
      reason: "token_scope",
    });
  });

  it("checks the primary for a tool that cannot take an account", async () => {
    const { find } = setup();
    expect(await find("probe_fixed").invoke({ account: "x" }, as(onlyWork))).toMatchObject({ ok: false, reason: "token_scope" });
    expect(await find("probe_fixed").invoke({ account: "x" }, as({ modules: { probe: { accounts: ["@primary"] } } }))).toMatchObject({ ok: true });
  });
});

describe("what a token is shown", () => {
  it("leaves out tools outside the scope", () => {
    const { catalogue } = setup();
    const restriction = restrictionFromScope(scope({ modules: { probe: { tools: ["read"] } } }));
    expect(catalogue.flatMap((tool) => viewFor(tool, restriction) ?? []).map((tool) => tool.name)).toEqual(["probe_read"]);
    expect(catalogue.flatMap((tool) => viewFor(tool, restrictionFromScope(scope({ modules: { other: {} } }))) ?? [])).toEqual([]);
  });

  it("lists only the accounts it may use, in the list and in the schema text", () => {
    const { find } = setup();
    const view = viewFor(find("probe_read"), restrictionFromScope(scope({ modules: { probe: { accounts: ["@primary", "work"] } } }))) as CatalogueTool;
    expect(view.accounts).toEqual(["principal", "work"]);
    const text = JSON.stringify(view.inputJsonSchema);
    expect(text).toContain("work");
    expect(text).not.toContain("home");
    // The tool as the operator serves it is unchanged.
    expect(JSON.stringify(find("probe_read").inputJsonSchema)).toContain("home");
  });

  it("makes the account required, and drops the primary's name, when the primary is out", () => {
    const { find } = setup();
    const view = viewFor(find("probe_read"), restrictionFromScope(scope({ modules: { probe: { accounts: ["work"] } } }))) as CatalogueTool;
    expect(view.accounts).toEqual(["work"]);
    expect(view.inputJsonSchema["required"]).toContain("account");
    const text = JSON.stringify(view.inputJsonSchema);
    expect(text).not.toContain("principal");
    expect(text).not.toContain("home");
    expect(text).not.toContain("Omit it");
  });

  it("hides a tool when no account it may use can run it", () => {
    const { find } = setup();
    const restriction = restrictionFromScope(scope({ modules: { probe: { accounts: ["work"] } } }));
    // `fixed` always runs on the primary, which this token may not use.
    expect(viewFor(find("probe_fixed"), restriction)).toBeUndefined();
    expect(viewFor(find("probe_read"), restrictionFromScope(scope({ modules: { probe: { accounts: ["ghost"] } } })))).toBeUndefined();
  });

  it("keeps a write tool listed for a token that cannot write", () => {
    const { find } = setup({ allowWrites: true });
    expect(viewFor(find("probe_write"), restrictionFromScope(scope({ modules: "*" })))?.name).toBe("probe_write");
  });
});
