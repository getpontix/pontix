import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PontixError, defineAdapter, defineTool, type Adapter, type AdapterSession } from "@pontix/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer } from "./server.js";

/**
 * What an MCP client sees from a tool, pinned exactly.
 *
 * Written before the call pipeline was moved out of `tools.ts` and kept as the
 * proof that moving it changed nothing a client can observe: the listing, the
 * result text, every error text and what is recorded about a call. Everything
 * is compared whole, never by pattern, because a reworded message is a change
 * to a contract that models and scripts read.
 */
interface Probe extends AdapterSession {
  readonly password: string;
}

interface Spy {
  /** What each tool's `execute` received, in order. */
  readonly seen: Array<{ tool: string; input: unknown }>;
  /** Calls to `flaky`, to tell a failure that was cached from one that was not. */
  flakyCalls: number;
  /** Calls to `cached`. */
  cachedCalls: number;
  readonly log: string[];
}

const GREET = z.object({ name: z.string() });
const empty = z.object({});

function probe(spy: Spy): Adapter<AdapterSession> {
  const greet = defineTool<Probe, typeof GREET>({
    name: "greet",
    description: "Greets someone.",
    input: GREET,
    readOnly: true,
    async execute(session, input) {
      spy.seen.push({ tool: "greet", input });
      return { hello: input.name, as: session.password };
    },
  });
  // A default and a transform that is not idempotent: parsing twice would show.
  const bump = defineTool<Probe, z.ZodTypeAny>({
    name: "bump",
    description: "Adds one.",
    input: z.object({ n: z.number().default(5).transform((n) => n + 1) }),
    readOnly: true,
    async execute(_session, input) {
      spy.seen.push({ tool: "bump", input });
      return input;
    },
  });
  const nothing = defineTool<Probe, typeof empty>({
    name: "nothing",
    description: "Returns nothing.",
    input: empty,
    readOnly: true,
    async execute() {
      return undefined;
    },
  });
  const big = defineTool<Probe, typeof empty>({
    name: "big",
    description: "Returns something JSON cannot carry.",
    input: empty,
    readOnly: true,
    async execute() {
      return { count: 10n };
    },
  });
  const typed = defineTool<Probe, typeof empty>({
    name: "typed",
    description: "Fails with a known error.",
    input: empty,
    readOnly: true,
    async execute() {
      throw new PontixError("rate_limited", "Slow down.", { retryAfterMs: 1_500 });
    },
  });
  const boom = defineTool<Probe, typeof empty>({
    name: "boom",
    description: "Fails with something unexpected.",
    input: empty,
    readOnly: true,
    async execute() {
      throw new Error("db password hunter2 at 10.0.0.7");
    },
  });
  const flaky = defineTool<Probe, typeof empty>({
    name: "flaky",
    description: "Fails once, then works. Cacheable.",
    input: empty,
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute() {
      spy.flakyCalls += 1;
      if (spy.flakyCalls === 1) throw new PontixError("upstream_unavailable", "Down for a moment.");
      return { calls: spy.flakyCalls };
    },
  });
  const cached = defineTool<Probe, typeof empty>({
    name: "cached",
    description: "Cacheable.",
    input: empty,
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute() {
      spy.cachedCalls += 1;
      return { calls: spy.cachedCalls };
    },
  });
  const send = defineTool<Probe, typeof empty>({
    name: "send",
    description: "Writes upstream.",
    input: empty,
    readOnly: false,
    async execute(session) {
      return { sentAs: session.password };
    },
  });
  const refined = defineTool<Probe, z.ZodTypeAny>({
    name: "refined",
    description: "Input with a refinement.",
    input: z.object({ n: z.number() }).refine((value) => value.n > 0),
    readOnly: true,
    async execute() {
      return { ok: true };
    },
  });

  return defineAdapter<Probe>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [{ name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true }],
    },
    tools: [greet, bump, nothing, big, typed, boom, flaky, cached, send, refined] as never,
    async createSession(context) {
      spy.log.push("open");
      return {
        password: context.credentials["password"] as string,
        async healthcheck() {},
        async close() {
          spy.log.push("close");
        },
      };
    },
  }) as unknown as Adapter<AdapterSession>;
}

const teardown: Array<() => Promise<void>> = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(teardown.splice(0).map((done) => done()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Result = { isError?: boolean; content: Array<{ type: string; text: string }> };

interface Served {
  readonly client: Client;
  readonly spy: Spy;
  readonly remove: () => Promise<void>;
  /** What was recorded about calls, oldest first, without the clock. */
  events(): unknown[];
  call(name: string, args?: Record<string, unknown>): Promise<Result>;
}

const ONE = { PONTIX_PROBE_PASSWORD: "prim" };
const TWO = { PONTIX_PROBE_PASSWORD: "prim", PONTIX_PROBE_PASSWORD__WORK: "wk" };

async function serve(options: ServeOptions): Promise<Served> {
  const spy: Spy = { seen: [], flakyCalls: 0, cachedCalls: 0, log: [] };
  const dir = mkdtempSync(join(tmpdir(), "pontix-behaviour-"));
  dirs.push(dir);
  const statusFile = join(dir, "status.json");

  const { server, close, removeModule } = await buildServer([probe(spy)], { statusFile, ...options });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  teardown.push(async () => {
    await client.close();
    await close();
  });

  return {
    client,
    spy,
    remove: () => removeModule("probe"),
    events: () => {
      const { events } = JSON.parse(readFileSync(statusFile, "utf8")) as { events: Array<Record<string, unknown>> };
      // Stored newest first; the clock is the only thing here that varies.
      return events
        .map(({ at: _at, durationMs: _durationMs, ...rest }) => rest)
        .reverse();
    },
    call: async (name, args = {}) => (await client.callTool({ name, arguments: args })) as Result,
  };
}

const ACCOUNT_DESCRIPTION =
  'Which account to use. Omit it for the primary account (principal). Accounts: principal, work. "default" also means the primary account.';

const GREET_SCHEMA = {
  type: "object",
  properties: { name: { type: "string" } },
  required: ["name"],
  $schema: "http://json-schema.org/draft-07/schema#",
};

describe("what tools/list says about a tool", () => {
  it("lists the description and input schema as declared when there is one account", async () => {
    const { client } = await serve({ env: { ...ONE } });
    const { tools } = await client.listTools();
    const greet = tools.find((tool) => tool.name === "probe_greet");

    expect(greet?.description).toBe("Greets someone.");
    expect(greet?.inputSchema).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
        // With one account the argument still exists, and says so.
        account: {
          type: "string",
          description:
            'Which account to use. Omit it for the primary account (principal). Accounts: principal. "default" also means the primary account.',
        },
      },
      required: ["name"],
      $schema: "http://json-schema.org/draft-07/schema#",
    });
  });

  it("adds an account argument naming every account when there are several", async () => {
    const { client } = await serve({ env: { ...TWO } });
    const { tools } = await client.listTools();
    const greet = tools.find((tool) => tool.name === "probe_greet");

    expect(greet?.description).toBe("Greets someone.");
    expect(greet?.inputSchema).toEqual({
      ...GREET_SCHEMA,
      properties: { name: { type: "string" }, account: { type: "string", description: ACCOUNT_DESCRIPTION } },
    });
  });

  it("says a tool with a refined schema always runs against the primary account, when there are several", async () => {
    const { client } = await serve({ env: { ...TWO } });
    const { tools } = await client.listTools();
    const refined = tools.find((tool) => tool.name === "probe_refined");

    expect(refined?.description).toBe("Input with a refinement. Always runs against the primary account.");
    expect(refined?.inputSchema).toEqual({
      type: "object",
      properties: { n: { type: "number" } },
      required: ["n"],
      $schema: "http://json-schema.org/draft-07/schema#",
    });
  });

  it("leaves the description of a refined schema alone when there is one account", async () => {
    const { client } = await serve({ env: { ...ONE } });
    const { tools } = await client.listTools();

    expect(tools.find((tool) => tool.name === "probe_refined")?.description).toBe("Input with a refinement.");
  });
});

describe("the result of a call that works", () => {
  it("is one text block holding the data as indented JSON", async () => {
    const { call, spy } = await serve({ env: { ...ONE } });

    expect(await call("probe_greet", { name: "Ana" })).toEqual({
      content: [{ type: "text", text: JSON.stringify({ hello: "Ana", as: "prim" }, null, 2) }],
    });
    // The adapter never sees the routing argument.
    expect(spy.seen).toEqual([{ tool: "greet", input: { name: "Ana" } }]);
  });

  it("is refused by the client for a tool that returns nothing, and still recorded as a success", async () => {
    const { call, events } = await serve({ env: { ...ONE } });

    // `JSON.stringify(undefined)` is not a string, so the text block is
    // malformed and the client rejects the whole result.
    await expect(call("probe_nothing")).rejects.toMatchObject({ code: -32602 });
    expect(events()).toEqual([{ module: "probe", tool: "probe_nothing", outcome: "ok" }]);
  });
});

describe("input that does not validate", () => {
  it("tells the client what is wrong, without running the tool or recording an event", async () => {
    const { call, spy, events } = await serve({ env: { ...ONE } });
    const result = await call("probe_greet", { name: 42 });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      {
        type: "text",
        text:
          "MCP error -32602: Input validation error: Invalid arguments for tool probe_greet: " +
          "Invalid input: expected string, received number at name",
      },
    ]);
    expect(spy.seen).toEqual([]);
    expect(events()).toEqual([]);
  });
});

describe("a schema with a default and a transform", () => {
  it("hands the adapter the parsed value, transformed exactly once", async () => {
    const { call, spy } = await serve({ env: { ...ONE } });

    expect(await call("probe_bump")).toEqual({ content: [{ type: "text", text: JSON.stringify({ n: 6 }, null, 2) }] });
    expect(await call("probe_bump", { n: 10 })).toEqual({ content: [{ type: "text", text: JSON.stringify({ n: 11 }, null, 2) }] });
    expect(spy.seen).toEqual([
      { tool: "bump", input: { n: 6 } },
      { tool: "bump", input: { n: 11 } },
    ]);
  });

  it("transforms once with several accounts too, where the schema is extended", async () => {
    const { call, spy } = await serve({ env: { ...TWO } });

    expect(await call("probe_bump", { n: 1, account: "work" })).toEqual({
      content: [{ type: "text", text: JSON.stringify({ n: 2 }, null, 2) }],
    });
    expect(spy.seen).toEqual([{ tool: "bump", input: { n: 2 } }]);
  });
});

describe("errors", () => {
  it("shows a known error as [code] message, and records its code and detail", async () => {
    const { call, events } = await serve({ env: { ...ONE } });

    expect(await call("probe_typed")).toEqual({
      isError: true,
      content: [{ type: "text", text: "[rate_limited] Slow down." }],
    });
    expect(events()).toEqual([
      { module: "probe", tool: "probe_typed", outcome: "error", code: "rate_limited", detail: "[rate_limited] Slow down." },
    ]);
  });

  it("shows anything else as the generic text, with nothing of the original", async () => {
    const { call, events } = await serve({ env: { ...ONE } });
    const generic = "[internal_error] The adapter failed unexpectedly. Check the server logs.";

    const result = await call("probe_boom");
    expect(result).toEqual({ isError: true, content: [{ type: "text", text: generic }] });
    // Recorded as the mapped text too, and without a code.
    expect(events()).toEqual([{ module: "probe", tool: "probe_boom", outcome: "error", detail: generic }]);
    expect(JSON.stringify(events())).not.toMatch(/hunter2|10\.0\.0\.7/);
  });

  it("refuses an account that does not exist, naming the ones that do", async () => {
    const { call, spy, events } = await serve({ env: { ...TWO } });

    expect(await call("probe_greet", { name: "Ana", account: "nobody" })).toEqual({
      isError: true,
      content: [{ type: "text", text: '[invalid_input] Unknown account "nobody" for probe. Known accounts: principal, work.' }],
    });
    expect(spy.seen).toEqual([]);
    expect(events()).toEqual([
      {
        module: "probe",
        tool: "probe_greet",
        outcome: "error",
        code: "invalid_input",
        detail: '[invalid_input] Unknown account "nobody" for probe. Known accounts: principal, work.',
      },
    ]);
  });

  it("refuses an account that is not available, and records the call against that account", async () => {
    const { call, events } = await serve({ env: { PONTIX_PROBE_PASSWORD__WORK: "wk" } });
    const text =
      '[upstream_unavailable] Account "principal" of probe is not available: ' +
      "[auth_required] Missing required credentials: PONTIX_PROBE_PASSWORD. Set them in the environment file.";

    expect(await call("probe_greet", { name: "Ana" })).toEqual({ isError: true, content: [{ type: "text", text }] });
    expect(events()).toEqual([
      { module: "probe", tool: "probe_greet", outcome: "error", code: "upstream_unavailable", detail: text },
    ]);
  });

  it("refuses a write for an account the grant does not cover, and records it against that account", async () => {
    const { call, events } = await serve({ env: { ...TWO }, allowWrites: ["probe_send:work"] });
    const text =
      'Writes are not enabled for account "principal" of probe. ' +
      "Grant it with --allow-writes=probe:principal, or probe for every account.";

    expect(await call("probe_send")).toEqual({
      isError: true,
      content: [{ type: "text", text: `[not_supported] ${text}` }],
    });
    expect(events()).toEqual([
      { module: "probe", tool: "probe_send", outcome: "error", code: "not_supported", detail: `[not_supported] ${text}` },
    ]);

    // The account the grant names is let through, and recorded as the account.
    expect(await call("probe_send", { account: "work" })).toEqual({
      content: [{ type: "text", text: JSON.stringify({ sentAs: "wk" }, null, 2) }],
    });
    expect(events()[1]).toEqual({ module: "probe", tool: "probe_send", account: "work", outcome: "ok" });
  });
});

describe("what is recorded about a call", () => {
  it("writes ok, then cached, with the account only when it is not the primary", async () => {
    const { call, events } = await serve({ env: { ...TWO } });

    await call("probe_cached");
    await call("probe_cached");
    await call("probe_cached", { account: "work" });
    await call("probe_cached", { account: "work" });

    expect(events()).toEqual([
      { module: "probe", tool: "probe_cached", outcome: "ok" },
      { module: "probe", tool: "probe_cached", outcome: "cached" },
      { module: "probe", tool: "probe_cached", account: "work", outcome: "ok" },
      { module: "probe", tool: "probe_cached", account: "work", outcome: "cached" },
    ]);
  });

  it("does not cache a call that failed", async () => {
    const { call, spy, events } = await serve({ env: { ...ONE } });

    const first = await call("probe_flaky");
    const second = await call("probe_flaky");
    const third = await call("probe_flaky");

    expect(first).toEqual({ isError: true, content: [{ type: "text", text: "[upstream_unavailable] Down for a moment." }] });
    expect(second).toEqual({ content: [{ type: "text", text: JSON.stringify({ calls: 2 }, null, 2) }] });
    // The success is what is kept.
    expect(third).toEqual(second);
    expect(spy.flakyCalls).toBe(2);
    expect(events()).toEqual([
      {
        module: "probe",
        tool: "probe_flaky",
        outcome: "error",
        code: "upstream_unavailable",
        detail: "[upstream_unavailable] Down for a moment.",
      },
      { module: "probe", tool: "probe_flaky", outcome: "ok" },
      { module: "probe", tool: "probe_flaky", outcome: "cached" },
    ]);
  });
});

describe("the session lease", () => {
  it("is given back after a call that works and after one that fails", async () => {
    const { call, remove, spy } = await serve({ env: { ...ONE } });

    await call("probe_greet", { name: "Ana" });
    await call("probe_boom");
    expect(spy.log).toEqual(["open"]);

    // A module taken away closes its session once the last lease is back: a
    // lease that leaked would keep it open for good.
    await remove();
    await until(() => spy.log.includes("close"));
    expect(spy.log).toEqual(["open", "close"]);
  });
});

describe("a result JSON cannot encode", () => {
  it("reaches the client as the generic error and is recorded as one", async () => {
    const { call, events } = await serve({ env: { ...ONE } });
    const generic = "[internal_error] The adapter failed unexpectedly. Check the server logs.";

    expect(await call("probe_big")).toEqual({ isError: true, content: [{ type: "text", text: generic }] });
    expect(events()).toEqual([
      // Recorded as a success first, because the call did succeed; the encoding
      // failed after, which is why a second event follows.
      { module: "probe", tool: "probe_big", outcome: "ok" },
      { module: "probe", tool: "probe_big", outcome: "error", detail: generic },
    ]);
  });
});

async function until(check: () => boolean, deadlineMs = 5_000): Promise<void> {
  const end = Date.now() + deadlineMs;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("the expected state did not arrive before the deadline");
}
