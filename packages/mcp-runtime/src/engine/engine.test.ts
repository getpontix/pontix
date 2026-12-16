import {
  DENY_EVERYTHING,
  PontixError,
  TtlCache,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type PermissionPolicy,
  type ThirdPartyConsent,
} from "@pontix/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildTools,
  connectorCatalogue,
  inputJsonSchema,
  type AccountRuntime,
  type AccountsPort,
  type CallRecord,
  type EngineTool,
  type PermissionOptions,
} from "./index.js";

/**
 * The engine on its own: no server, no protocol, fake accounts. What a client
 * of any kind gets from it is decided here, so it is tested here.
 */
interface Probe extends AdapterSession {
  readonly who: string;
}

interface World {
  readonly ran: Array<{ tool: string; who: string; input: unknown }>;
  readonly events: CallRecord[];
  /** Leases taken and not yet given back. */
  open: number;
  borrowed: number;
  flaky: number;
  cached: number;
  /** Makes the next `borrow` throw, as a runtime that is reconnecting does. */
  borrowFails: PontixError | undefined;
}

const empty = z.object({});

function adapter(world: World): Adapter<AdapterSession> {
  const greet = defineTool<Probe, z.ZodTypeAny>({
    name: "greet",
    description: "Greets someone.",
    input: z.object({ name: z.string() }),
    readOnly: true,
    async execute(session, input) {
      world.ran.push({ tool: "greet", who: session.who, input });
      return { hello: (input as { name: string }).name, as: session.who };
    },
  });
  // A transform that is not idempotent: a second parse would show.
  const bump = defineTool<Probe, z.ZodTypeAny>({
    name: "bump",
    description: "Adds one.",
    input: z.object({ n: z.number().default(5).transform((n) => n + 1) }),
    readOnly: true,
    async execute(session, input) {
      world.ran.push({ tool: "bump", who: session.who, input });
      return input;
    },
  });
  const send = defineTool<Probe, typeof empty>({
    name: "send",
    description: "Writes upstream.",
    input: empty,
    readOnly: false,
    async execute(session) {
      world.ran.push({ tool: "send", who: session.who, input: {} });
      return { sentAs: session.who };
    },
  });
  const people = defineTool<Probe, typeof empty>({
    name: "people",
    description: "Returns other people.",
    input: empty,
    readOnly: true,
    thirdPartyData: ["names"],
    async execute(session) {
      world.ran.push({ tool: "people", who: session.who, input: {} });
      return { names: ["Ana"] };
    },
  });
  const boom = defineTool<Probe, typeof empty>({
    name: "boom",
    description: "Fails unexpectedly.",
    input: empty,
    readOnly: true,
    async execute() {
      throw new Error("db password hunter2 at 10.0.0.7");
    },
  });
  const slow = defineTool<Probe, typeof empty>({
    name: "slow",
    description: "Is told to wait.",
    input: empty,
    readOnly: true,
    async execute() {
      throw new PontixError("rate_limited", "Slow down.", { retryAfterMs: 1_500 });
    },
  });
  const flaky = defineTool<Probe, typeof empty>({
    name: "flaky",
    description: "Fails once. Cacheable.",
    input: empty,
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute() {
      world.flaky += 1;
      if (world.flaky === 1) throw new PontixError("upstream_unavailable", "Down.");
      return { calls: world.flaky };
    },
  });
  const cached = defineTool<Probe, typeof empty>({
    name: "cached",
    description: "Cacheable.",
    input: empty,
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute() {
      world.cached += 1;
      return { calls: world.cached };
    },
  });
  const big = defineTool<Probe, typeof empty>({
    name: "big",
    description: "Returns what JSON cannot carry.",
    input: empty,
    readOnly: true,
    async execute() {
      return { count: 10n };
    },
  });
  // Its own `account`: it belongs to the adapter and cannot be routed.
  const owned = defineTool<Probe, z.ZodTypeAny>({
    name: "owned",
    description: "Has an account argument of its own.",
    input: z.object({ account: z.string() }),
    readOnly: true,
    async execute(session, input) {
      world.ran.push({ tool: "owned", who: session.who, input });
      return input;
    },
  });

  return defineAdapter<Probe>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: { fields: [] },
    tools: [greet, bump, send, people, boom, slow, flaky, cached, big, owned] as never,
    async createSession() {
      throw new Error("the engine never opens a session itself");
    },
  }) as unknown as Adapter<AdapterSession>;
}

function newWorld(): World {
  return { ran: [], events: [], open: 0, borrowed: 0, flaky: 0, cached: 0, borrowFails: undefined };
}

/** Accounts as named, the first being the primary. Each has its own caches. */
function accountsOf(world: World, names: readonly string[]): AccountsPort {
  const runtimes = new Map<string, AccountRuntime>();
  for (const name of names) {
    const caches = new Map<string, TtlCache<unknown>>();
    runtimes.set(name, {
      borrow() {
        if (world.borrowFails !== undefined) throw world.borrowFails;
        world.open += 1;
        world.borrowed += 1;
        let given = false;
        return {
          session: { who: name, async healthcheck() {}, async close() {} } as Probe,
          context: {} as AdapterContext,
          done() {
            if (given) return;
            given = true;
            world.open -= 1;
          },
        };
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

function tools(
  world: World,
  options: PermissionOptions,
  names: readonly string[] = ["principal"],
): Map<string, EngineTool> {
  const built = buildTools(adapter(world), accountsOf(world, names), options, { record: (event) => world.events.push(event) });
  const served = new Map<string, EngineTool>();
  for (const entry of built) if (entry.kind === "served") served.set(entry.tool.name, entry.tool);
  return served;
}

/** What was recorded, without the clock. */
function recorded(world: World): unknown[] {
  return world.events.map(({ at: _at, durationMs: _durationMs, ...rest }) => rest);
}

const GENERIC = "[internal_error] The adapter failed unexpectedly. Check the server logs.";

describe("building the tools of a module", () => {
  it("serves read-only tools and reports the rest as skipped, with why", () => {
    const entries = buildTools(adapter(newWorld()), accountsOf(newWorld(), ["principal"]), {});

    const skipped = entries.flatMap((entry) => (entry.kind === "skipped" ? [[entry.name, entry.refusal]] : []));
    expect(skipped).toEqual([
      ["probe_send", { gate: "writes", granted: "nothing" }],
      ["probe_people", { gate: "third_party_data", returns: ["names"] }],
    ]);
    expect(entries.flatMap((entry) => (entry.kind === "served" ? [entry.tool.name] : []))).toEqual([
      "probe_greet",
      "probe_bump",
      "probe_boom",
      "probe_slow",
      "probe_flaky",
      "probe_cached",
      "probe_big",
      "probe_owned",
    ]);
  });

  it("says a write grant that names something else is not this tool's", () => {
    const [skipped] = buildTools(adapter(newWorld()), accountsOf(newWorld(), ["principal"]), { allowWrites: ["other"] }).filter(
      (entry) => entry.kind === "skipped" && entry.name === "probe_send",
    );

    expect(skipped).toMatchObject({ refusal: { gate: "writes", granted: "other" } });
  });

  it("serves the tools a grant and a consent open", () => {
    const served = tools(newWorld(), { allowWrites: true, thirdPartyConsent: { probe: { people: ["names"] } } });

    expect([...served.keys()]).toContain("probe_send");
    expect([...served.keys()]).toContain("probe_people");
    expect(served.get("probe_people")?.thirdPartyData).toEqual(["names"]);
  });

  it("adds an account argument to the schema, and says so when a tool cannot take one", () => {
    const one = tools(newWorld(), {});
    const several = tools(newWorld(), {}, ["principal", "work"]);

    expect(one.get("probe_greet")?.description).toBe("Greets someone.");
    expect(one.get("probe_greet")?.routesAccounts).toBe(true);
    expect(one.get("probe_owned")?.routesAccounts).toBe(false);
    // Said only when there is another account the tool could have run on.
    expect(one.get("probe_owned")?.description).toBe("Has an account argument of its own.");
    expect(several.get("probe_owned")?.description).toBe("Has an account argument of its own. Always runs against the primary account.");
    expect(several.get("probe_greet")?.inputSchema.safeParse({ name: "Ana", account: "work" }).success).toBe(true);
  });
});

describe("invoke", () => {
  it("validates, naming the paths and never the values, and runs and records nothing", async () => {
    const world = newWorld();
    const result = await tools(world, {}).get("probe_greet")?.invoke({ name: 42 });

    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_input" },
      message: expect.stringMatching(/^\[invalid_input\] Invalid arguments for probe_greet: name: /),
    });
    expect(world.ran).toEqual([]);
    expect(world.events).toEqual([]);
    expect(world.borrowed).toBe(0);
  });

  it("does not echo a value that failed validation", async () => {
    const world = newWorld();
    const result = await tools(world, {}).get("probe_bump")?.invoke({ n: "hunter2" });

    expect(result?.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("answers with the generic failure when the schema itself throws, exposing nothing of it", async () => {
    const world = newWorld();
    const throwing = defineTool<Probe, z.ZodTypeAny>({
      name: "throwing",
      description: "Its transform throws.",
      input: z.object({
        n: z.number().transform((): number => {
          throw new Error("db password hunter2");
        }),
      }),
      readOnly: true,
      async execute() {
        world.ran.push({ tool: "throwing", who: "", input: {} });
        return {};
      },
    });
    const only = { ...adapter(world), tools: [throwing] } as unknown as Adapter<AdapterSession>;
    const [entry] = buildTools(only, accountsOf(world, ["principal"]), {});
    if (entry?.kind !== "served") throw new Error("the tool was not served");

    expect(await entry.tool.invoke({ n: 1 })).toEqual({ ok: false, error: { code: "internal_error" }, message: GENERIC });
    expect(world.ran).toEqual([]);
  });

  it("runs on input that validates and answers with the data, its JSON and the account", async () => {
    const world = newWorld();
    const result = await tools(world, {}).get("probe_greet")?.invoke({ name: "Ana" });

    expect(result).toEqual({
      ok: true,
      data: { hello: "Ana", as: "principal" },
      json: JSON.stringify({ hello: "Ana", as: "principal" }, null, 2),
      cached: false,
      account: "principal",
    });
    expect(world.ran).toEqual([{ tool: "greet", who: "principal", input: { name: "Ana" } }]);
  });

  it("applies a transform exactly once", async () => {
    const world = newWorld();
    const bump = tools(world, {}).get("probe_bump");

    await bump?.invoke({});
    await bump?.invoke({ n: 10 });

    expect(world.ran.map((run) => run.input)).toEqual([{ n: 6 }, { n: 11 }]);
  });
});

describe("invokeParsed", () => {
  it("takes the host's own parse as it is, so a transform is applied once there and not again", async () => {
    const world = newWorld();
    const bump = tools(world, {}).get("probe_bump") as EngineTool;

    // What a host that has to parse first does: parse with the tool's schema, hand over the result.
    const parsed = await bump.inputSchema.parseAsync({ n: 1 });
    await bump.invokeParsed(parsed);

    expect(parsed).toEqual({ n: 2 });
    expect(world.ran.map((run) => run.input)).toEqual([{ n: 2 }]);
  });

  it("does not validate: that is what makes it the host's job", async () => {
    const world = newWorld();
    const greet = tools(world, {}).get("probe_greet") as EngineTool;

    await greet.invokeParsed({ name: 42 });

    expect(world.ran.map((run) => run.input)).toEqual([{ name: 42 }]);
  });
});

describe("which account answers", () => {
  it("answers as the primary by default, and as the named account otherwise, without handing the adapter `account`", async () => {
    const world = newWorld();
    const greet = tools(world, {}, ["principal", "work"]).get("probe_greet") as EngineTool;

    expect(await greet.invoke({ name: "A" })).toMatchObject({ ok: true, account: "principal" });
    expect(await greet.invoke({ name: "B", account: "work" })).toMatchObject({ ok: true, account: "work", data: { as: "work" } });
    expect(await greet.invoke({ name: "C", account: "default" })).toMatchObject({ ok: true, account: "principal" });

    expect(world.ran).toEqual([
      { tool: "greet", who: "principal", input: { name: "A" } },
      { tool: "greet", who: "work", input: { name: "B" } },
      { tool: "greet", who: "principal", input: { name: "C" } },
    ]);
  });

  it("records the account only when it is not the primary", async () => {
    const world = newWorld();
    const greet = tools(world, {}, ["principal", "work"]).get("probe_greet") as EngineTool;

    await greet.invoke({ name: "A" });
    await greet.invoke({ name: "B", account: "work" });

    expect(recorded(world)).toEqual([
      { module: "probe", tool: "probe_greet", outcome: "ok" },
      { module: "probe", tool: "probe_greet", account: "work", outcome: "ok" },
    ]);
  });

  it("fails for an account that does not exist, runs nothing and records the failure", async () => {
    const world = newWorld();
    const result = await (tools(world, {}, ["principal", "work"]).get("probe_greet") as EngineTool).invoke({ name: "A", account: "nobody" });

    const message = '[invalid_input] Unknown account "nobody" for probe. Known accounts: principal, work.';
    expect(result).toEqual({ ok: false, error: { code: "invalid_input" }, message, reason: "unknown_account" });
    expect(world.ran).toEqual([]);
    expect(recorded(world)).toEqual([
      { module: "probe", tool: "probe_greet", outcome: "error", code: "invalid_input", detail: message },
    ]);
  });

  it("hands a tool with an account of its own that account, untouched, on the primary", async () => {
    const world = newWorld();
    const owned = tools(world, {}, ["principal", "work"]).get("probe_owned") as EngineTool;

    expect(await owned.invoke({ account: "work" })).toMatchObject({ ok: true, account: "principal", data: { account: "work" } });
    expect(world.ran).toEqual([{ tool: "owned", who: "principal", input: { account: "work" } }]);
  });
});

describe("writes", () => {
  it("refuse an account the grant does not cover, and allow the one it names", async () => {
    const world = newWorld();
    const send = tools(world, { allowWrites: ["probe_send:work"] }, ["principal", "work"]).get("probe_send") as EngineTool;
    const text =
      'Writes are not enabled for account "principal" of probe. ' +
      "Grant it with --allow-writes=probe:principal, or probe for every account.";

    expect(await send.invoke({})).toEqual({ ok: false, error: { code: "not_supported" }, message: `[not_supported] ${text}`, reason: "writes" });
    expect(world.ran).toEqual([]);
    expect(world.borrowed).toBe(0);

    expect(await send.invoke({ account: "work" })).toMatchObject({ ok: true, data: { sentAs: "work" } });
    expect(recorded(world)).toEqual([
      { module: "probe", tool: "probe_send", outcome: "error", code: "not_supported", detail: `[not_supported] ${text}` },
      { module: "probe", tool: "probe_send", account: "work", outcome: "ok" },
    ]);
  });

  it("are refused with the same text when the grant no longer matches at call time", async () => {
    const world = newWorld();
    const options: { allowWrites: boolean | readonly string[] } = { allowWrites: true };
    const send = tools(world, options).get("probe_send") as EngineTool;

    options.allowWrites = [];
    const result = await send.invoke({});

    expect(result).toMatchObject({
      ok: false,
      message:
        '[not_supported] Writes are not enabled for account "principal" of probe. ' +
        "Grant it with --allow-writes=probe:principal, or probe for every account.",
    });
    expect(world.ran).toEqual([]);
  });
});

describe("third-party data", () => {
  it("is refused at call time when the consent was withdrawn after the tool was built", async () => {
    const world = newWorld();
    let consent: ThirdPartyConsent = { probe: { people: ["names"] } };
    // Exposed through a getter, as the server does: the engine must read it live.
    const options: PermissionOptions = {
      get thirdPartyConsent() {
        return consent;
      },
    };
    const people = tools(world, options).get("probe_people") as EngineTool;

    expect(await people.invoke({})).toMatchObject({ ok: true });

    consent = {};
    const result = await people.invoke({});

    expect(result).toEqual({
      ok: false,
      error: { code: "not_supported" },
      message:
        "[not_supported] probe_people returns other people's data (names) and the operator has not allowed it. " +
        "Allow it in the control panel, or start the server with allowThirdPartyData.",
      reason: "third_party_data",
    });
    expect(world.ran).toHaveLength(1);
    expect(world.events.map((event) => event.outcome)).toEqual(["ok", "error"]);
    expect(world.events[1]?.code).toBe("not_supported");
  });

  it("is refused when the tool now declares a kind the consent does not hold", async () => {
    const world = newWorld();
    const options: { thirdPartyConsent: ThirdPartyConsent } = { thirdPartyConsent: { probe: { people: ["names"] } } };
    const people = tools(world, options).get("probe_people") as EngineTool;

    options.thirdPartyConsent = { probe: { people: ["levels"] } };

    expect(await people.invoke({})).toMatchObject({ ok: false, error: { code: "not_supported" } });
  });
});

describe("the cache", () => {
  it("answers a repeat from the cache, says so, and records it as cached", async () => {
    const world = newWorld();
    const cached = tools(world, {}).get("probe_cached") as EngineTool;

    expect(await cached.invoke({})).toMatchObject({ ok: true, cached: false, data: { calls: 1 } });
    expect(await cached.invoke({})).toMatchObject({ ok: true, cached: true, data: { calls: 1 } });
    expect(world.cached).toBe(1);
    expect(world.events.map((event) => event.outcome)).toEqual(["ok", "cached"]);
  });

  it("keeps each account's answers to itself", async () => {
    const world = newWorld();
    const cached = tools(world, {}, ["principal", "work"]).get("probe_cached") as EngineTool;

    await cached.invoke({});
    expect(await cached.invoke({ account: "work" })).toMatchObject({ cached: false, data: { calls: 2 } });
    expect(await cached.invoke({ account: "work" })).toMatchObject({ cached: true, data: { calls: 2 } });
  });

  it("does not cache a failure", async () => {
    const world = newWorld();
    const flaky = tools(world, {}).get("probe_flaky") as EngineTool;

    expect(await flaky.invoke({})).toMatchObject({ ok: false, message: "[upstream_unavailable] Down." });
    expect(await flaky.invoke({})).toMatchObject({ ok: true, cached: false, data: { calls: 2 } });
    expect(await flaky.invoke({})).toMatchObject({ ok: true, cached: true, data: { calls: 2 } });
    expect(world.flaky).toBe(2);
  });
});

describe("the session lease", () => {
  it("is given back after a call that works, one that fails and one that cannot be encoded", async () => {
    const world = newWorld();
    const served = tools(world, {});

    await served.get("probe_greet")?.invoke({ name: "Ana" });
    expect(world.open).toBe(0);
    await served.get("probe_boom")?.invoke({});
    expect(world.open).toBe(0);
    await served.get("probe_big")?.invoke({});
    expect(world.open).toBe(0);
    expect(world.borrowed).toBe(3);
  });

  it("is given back when no cache key can be made from the input", async () => {
    const world = newWorld();
    const result = await (tools(world, {}).get("probe_cached") as EngineTool).invokeParsed({ n: 1n });

    expect(result).toMatchObject({ ok: false, error: { code: "internal_error" } });
    expect(world.borrowed).toBe(1);
    expect(world.open).toBe(0);
  });

  it("is never taken for a call that was refused first", async () => {
    const world = newWorld();
    await (tools(world, {}, ["principal", "work"]).get("probe_greet") as EngineTool).invoke({ name: "A", account: "nobody" });

    expect(world.borrowed).toBe(0);
  });

  it("fails the call, and records it, when the runtime cannot lend a session", async () => {
    const world = newWorld();
    world.borrowFails = new PontixError("upstream_unavailable", "probe is reconnecting after a credentials change; try again in a moment.");

    const result = await (tools(world, {}).get("probe_greet") as EngineTool).invoke({ name: "Ana" });

    expect(result).toEqual({
      ok: false,
      error: { code: "upstream_unavailable" },
      message: "[upstream_unavailable] probe is reconnecting after a credentials change; try again in a moment.",
    });
    expect(world.events.map((event) => event.outcome)).toEqual(["error"]);
  });
});

describe("failures", () => {
  it("carry the code and the wait of a known error", async () => {
    const result = await (tools(newWorld(), {}).get("probe_slow") as EngineTool).invoke({});

    expect(result).toEqual({
      ok: false,
      error: { code: "rate_limited", retryAfterMs: 1_500 },
      message: "[rate_limited] Slow down.",
    });
  });

  it("expose nothing of an error that was not a PontixError", async () => {
    const world = newWorld();
    const result = await (tools(world, {}).get("probe_boom") as EngineTool).invoke({});

    expect(result).toEqual({ ok: false, error: { code: "internal_error" }, message: GENERIC });
    expect(JSON.stringify([result, world.events])).not.toMatch(/hunter2|10\.0\.0\.7/);
    expect(recorded(world)).toEqual([{ module: "probe", tool: "probe_boom", outcome: "error", detail: GENERIC }]);
  });

  it("treat a result that cannot be encoded as a failed call, recorded after the success it was", async () => {
    const world = newWorld();
    const result = await (tools(world, {}).get("probe_big") as EngineTool).invoke({});

    expect(result).toEqual({ ok: false, error: { code: "internal_error" }, message: GENERIC });
    expect(recorded(world)).toEqual([
      { module: "probe", tool: "probe_big", outcome: "ok" },
      { module: "probe", tool: "probe_big", outcome: "error", detail: GENERIC },
    ]);
  });
});

describe("the catalogue of a module", () => {
  const catalogue = (world: World, options: PermissionOptions, names: readonly string[] = ["principal"]) =>
    new Map(connectorCatalogue(adapter(world), accountsOf(world, names), options, { record: (event) => world.events.push(event) }).map((tool) => [tool.name, tool]));

  it("lists what is served under the rules and leaves out the rest", () => {
    const listed = catalogue(newWorld(), {});

    expect([...listed.keys()]).toEqual(["probe_greet", "probe_bump", "probe_boom", "probe_slow", "probe_flaky", "probe_cached", "probe_big", "probe_owned"]);
    expect(catalogue(newWorld(), { allowWrites: true, allowThirdPartyData: true }).has("probe_send")).toBe(true);
    expect(catalogue(newWorld(), { allowWrites: true, allowThirdPartyData: true }).has("probe_people")).toBe(true);
  });

  it("describes a tool without protocol: where it lives, what it can touch and which accounts it takes", () => {
    const listed = catalogue(newWorld(), { allowThirdPartyData: true }, ["principal", "work"]);

    expect(listed.get("probe_people")).toMatchObject({
      name: "probe_people",
      source: "connector",
      moduleId: "probe",
      toolName: "people",
      readOnly: true,
      thirdPartyData: ["names"],
      accounts: ["principal", "work"],
    });
    // Its own `account` argument cannot be routed, so no account list is offered.
    expect(listed.get("probe_owned")).not.toHaveProperty("accounts");
    expect(listed.get("probe_greet")).not.toHaveProperty("thirdPartyData");
  });

  it("gives the input as JSON Schema, with `account` when the tool routes one", () => {
    const listed = catalogue(newWorld(), {}, ["principal", "work"]);
    const greet = listed.get("probe_greet")?.inputJsonSchema as { properties: Record<string, unknown>; required?: string[] };

    expect(Object.keys(greet.properties).sort()).toEqual(["account", "name"]);
    expect(greet.required).toEqual(["name"]);
    // The input side: the default of `bump` is not required of a caller.
    expect((listed.get("probe_bump")?.inputJsonSchema as { required?: string[] }).required ?? []).not.toContain("n");
  });

  it("does not throw on a schema JSON cannot say, and says anything for that part", () => {
    const odd = z.object({ when: z.date(), run: z.function(), n: z.number().transform(String), name: z.string() });

    const schema = inputJsonSchema(odd) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(["n", "name", "run", "when"]);
    expect(schema.properties["name"]).toEqual({ type: "string" });
  });

  it("runs through an entry exactly as through the engine tool: same result, same record", async () => {
    const viaEntry = newWorld();
    const viaTool = newWorld();
    const options: PermissionOptions = {};

    const entryResult = await catalogue(viaEntry, options, ["principal", "work"]).get("probe_greet")?.invoke({ name: "Ana", account: "work" });
    const toolResult = await tools(viaTool, options, ["principal", "work"]).get("probe_greet")?.invoke({ name: "Ana", account: "work" });

    expect(entryResult).toEqual(toolResult);
    expect(entryResult).toMatchObject({ ok: true, account: "work", data: { hello: "Ana", as: "work" } });
    expect(recorded(viaEntry)).toEqual(recorded(viaTool));
    expect(recorded(viaEntry)).toEqual([{ module: "probe", tool: "probe_greet", account: "work", outcome: "ok" }]);
  });

  it("validates input the way the engine tool does", async () => {
    const world = newWorld();
    const result = await catalogue(world, {}).get("probe_greet")?.invoke({ name: 7 });

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(result).not.toHaveProperty("reason");
    expect(world.ran).toEqual([]);
  });

  it("refuses with the rules as they are at the call, whatever it was built with", async () => {
    const world = newWorld();
    const options: { permissions?: PermissionPolicy } = {};
    const entry = catalogue(world, options).get("probe_greet");
    options.permissions = DENY_EVERYTHING;

    expect(await entry?.invoke({ name: "Ana" })).toMatchObject({ ok: false, reason: "blocked" });
    expect(world.ran).toEqual([]);
  });
});

describe("why a call failed", () => {
  it("tells a refusal by the operator's rules apart: blocked, writes and third-party data", async () => {
    const world = newWorld();

    const rules: { permissions?: PermissionPolicy } = {};
    const greet = tools(world, rules).get("probe_greet") as EngineTool;
    rules.permissions = DENY_EVERYTHING;
    expect(await greet.invoke({ name: "Ana" })).toMatchObject({ error: { code: "not_supported" }, reason: "blocked" });

    const flag: { allowWrites: boolean | string[] } = { allowWrites: true };
    const send = tools(world, flag).get("probe_send") as EngineTool;
    flag.allowWrites = [];
    expect(await send.invoke({})).toMatchObject({ error: { code: "not_supported" }, reason: "writes" });

    const consent: { allowThirdPartyData: boolean } = { allowThirdPartyData: true };
    const people = tools(world, consent).get("probe_people") as EngineTool;
    consent.allowThirdPartyData = false;
    expect(await people.invoke({})).toMatchObject({ error: { code: "not_supported" }, reason: "third_party_data" });
  });

  it("says an account that does not exist, which has no refusal's code", async () => {
    const world = newWorld();
    const greet = tools(world, {}, ["principal", "work"]).get("probe_greet") as EngineTool;

    expect(await greet.invoke({ name: "Ana", account: "nobody" })).toMatchObject({ error: { code: "invalid_input" }, reason: "unknown_account" });
  });

  it("gives no reason for a connector's own not_supported, nor for any other failure", async () => {
    const world = newWorld();
    const refuses = defineTool<Probe, typeof empty>({
      name: "refuses",
      description: "Says the service cannot do that.",
      input: empty,
      readOnly: true,
      async execute() {
        throw new PontixError("not_supported", "This service cannot do that.");
      },
    });
    const own = defineAdapter<Probe>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: { fields: [] },
      tools: [refuses] as never,
      async createSession() {
        throw new Error("the engine never opens a session itself");
      },
    }) as unknown as Adapter<AdapterSession>;
    const [entry] = buildTools(own, accountsOf(world, ["principal"]), {});
    const result = entry?.kind === "served" ? await entry.tool.invoke({}) : undefined;

    expect(result).toMatchObject({ ok: false, error: { code: "not_supported" }, message: "[not_supported] This service cannot do that." });
    expect(result).not.toHaveProperty("reason");
    expect(await (tools(world, {}).get("probe_boom") as EngineTool).invoke({})).not.toHaveProperty("reason");
  });
});

describe("who asked", () => {
  it("writes the access path and the token id of a call that did not come through MCP", async () => {
    const world = newWorld();
    const greet = tools(world, {}).get("probe_greet") as EngineTool;

    await greet.invoke({ name: "Ana" }, { via: "rest", tokenId: "tok_1" });
    await greet.invoke({ name: "Ana" }, { via: "cli" });

    expect(recorded(world)).toEqual([
      { module: "probe", tool: "probe_greet", outcome: "ok", via: "rest", tokenId: "tok_1" },
      { module: "probe", tool: "probe_greet", outcome: "ok", via: "cli" },
    ]);
  });

  it("writes nothing extra for MCP or for no caller, which is what every record has always looked like", async () => {
    const world = newWorld();
    const greet = tools(world, {}).get("probe_greet") as EngineTool;

    await greet.invoke({ name: "Ana" }, { via: "mcp" });
    await greet.invokeParsed({ name: "Ana" }, { via: "mcp" });
    await greet.invoke({ name: "Ana" });

    expect(recorded(world)).toEqual(Array(3).fill({ module: "probe", tool: "probe_greet", outcome: "ok" }));
  });

  it("records the caller of a refused call too, and never what was sent", async () => {
    const world = newWorld();
    const options: { permissions?: PermissionPolicy } = {};
    const greet = tools(world, options).get("probe_greet") as EngineTool;
    options.permissions = DENY_EVERYTHING;

    await greet.invoke({ name: "hunter2" }, { via: "rest", tokenId: "tok_2" });

    const [event] = world.events;
    expect(event).toMatchObject({ outcome: "error", via: "rest", tokenId: "tok_2" });
    expect(JSON.stringify(event)).not.toContain("hunter2");
  });
});
