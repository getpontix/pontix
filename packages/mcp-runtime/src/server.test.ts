import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PontixError,
  parsePermissions,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
} from "@pontix/core";
import { SecretStore } from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ServeOptions } from "./options.js";
import { buildServer, startModules } from "./server.js";
import { unmatchedRuleTools, unmatchedWriteGrants } from "./tools.js";

/**
 * These tests drive the runtime through a real MCP client over an in-memory
 * transport, because the thing worth protecting is what a client actually
 * sees: tool names, the input schema, the write gate, and error text. A test
 * that asserted against the SDK's internals would have passed while the
 * runtime handed the SDK a schema it could not read.
 */

const ENV = { PONTIX_FAKE_TOKEN: "token-value" } as const;

interface FakeSession extends AdapterSession {
  readonly calls: { search: number };
}

function buildAdapter(
  overrides: { search?: () => Promise<unknown>; erase?: () => Promise<unknown> } = {},
): Adapter<FakeSession> {
  const calls = { search: 0 };

  const search = defineTool<FakeSession, z.ZodObject<{ query: z.ZodString }>>({
    name: "search_items",
    description: "Search items by free text.",
    input: z.object({ query: z.string().min(1).describe("What to look for") }),
    readOnly: true,
    cacheTtlMs: 60_000,
    async execute(session) {
      session.calls.search += 1;
      return overrides.search ? await overrides.search() : { hits: session.calls.search };
    },
  });

  const erase = defineTool<FakeSession, z.ZodObject<Record<string, never>>>({
    name: "erase_everything",
    description: "Destroys data upstream.",
    input: z.object({}),
    readOnly: false,
    async execute() {
      return overrides.erase ? await overrides.erase() : { erased: true };
    },
  });

  // Read-only, and about other people. The two gates are independent on
  // purpose: being allowed to write says nothing about being willing to hand a
  // third party's name to a model provider.
  const roster = defineTool<FakeSession, z.ZodObject<Record<string, never>>>({
    name: "list_other_people",
    description: "Lists the other people involved.",
    input: z.object({}),
    readOnly: true,
    thirdPartyData: ["names", "email addresses"],
    async execute() {
      return { people: ["someone else"] };
    },
  });

  return defineAdapter<FakeSession>({
    id: "fake",
    displayName: "Fake",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        {
          name: "token",
          env: "PONTIX_FAKE_TOKEN",
          description: "Token for the fake service",
          secret: true,
          required: true,
        },
      ],
    },
    tools: [search, erase, roster],
    async createSession(_context: AdapterContext): Promise<FakeSession> {
      return {
        calls,
        async healthcheck() {},
        async close() {},
      };
    },
  });
}

const openConnections: Array<() => Promise<void>> = [];

async function connect(
  adapter: Adapter<FakeSession>,
  options: ServeOptions = {},
): Promise<Client> {
  const { server, close } = await buildServer([adapter], { env: { ...ENV }, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  openConnections.push(async () => {
    await client.close();
    await close();
  });
  return client;
}

afterEach(async () => {
  await Promise.all(openConnections.splice(0).map((teardown) => teardown()));
});

/** A second module with its own id, so namespacing and isolation are testable. */
function otherAdapter(overrides: { healthcheck?: () => Promise<void> } = {}): Adapter<FakeSession> {
  const base = buildAdapter();
  return defineAdapter<FakeSession>({
    ...base,
    id: "other",
    displayName: "Other",
    credentials: {
      fields: [
        {
          name: "token",
          env: "PONTIX_OTHER_TOKEN",
          description: "Token for the other service",
          secret: true,
          required: true,
        },
      ],
    },
    tools: base.tools.filter((tool) => tool.readOnly),
    async createSession(context: AdapterContext): Promise<FakeSession> {
      const session = await base.createSession(context);
      return { ...session, healthcheck: overrides.healthcheck ?? session.healthcheck };
    },
  });
}

const BOTH = { ...ENV, PONTIX_OTHER_TOKEN: "other-token" } as const;

describe("buildServer as a hub", () => {
  it("serves every module from one server, namespaced by module id", async () => {
    const { server, close, modules } = await buildServer([buildAdapter(), otherAdapter()], {
      env: { ...BOTH },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "fake_search_items",
      "other_search_items",
      "pontix_status",
    ]);
    expect(modules().map((module) => module.state)).toEqual(["ready", "ready"]);
    await client.close();
    await close();
  });

  it("keeps serving the modules that started when one cannot", async () => {
    // The whole reason one process is acceptable: a missing password takes down
    // its own connector and nothing else.
    const { server, close, modules } = await buildServer([buildAdapter(), otherAdapter()], {
      env: { ...ENV },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).not.toContain("other_search_items");
    expect(tools.map((tool) => tool.name)).toContain("fake_search_items");
    expect(modules().find((module) => module.id === "other")).toMatchObject({
      state: "unavailable",
      tools: [],
      credentials: ["PONTIX_OTHER_TOKEN"],
    });
    await client.close();
    await close();
  });

  it("reports through pontix_status what is ready and what has to be fixed", async () => {
    const { server, close } = await buildServer(
      [buildAdapter(), otherAdapter({ healthcheck: async () => {
        throw new PontixError("auth_failed", "upstream rejected the credentials");
      } })],
      { env: { ...BOTH } },
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const result = await client.callTool({ name: "pontix_status", arguments: {} });
    const [block] = result.content as Array<{ type: string; text: string }>;
    const { modules } = JSON.parse(block?.text ?? "{}") as {
      modules: Array<{ id: string; state: string; problem?: string; credentials: string[] }>;
    };

    expect(modules.find((module) => module.id === "fake")).toMatchObject({ state: "ready" });
    const broken = modules.find((module) => module.id === "other");
    expect(broken?.state).toBe("unavailable");
    // Actionable: the mapped reason, plus which variables to go and look at.
    expect(broken?.problem).toBe("[auth_failed] upstream rejected the credentials");
    expect(broken?.credentials).toEqual(["PONTIX_OTHER_TOKEN"]);
    await client.close();
    await close();
  });

  it("never lets a module's failure reach the client as a raw error", async () => {
    const { modules } = await buildServer(
      [buildAdapter(), otherAdapter({ healthcheck: async () => {
        throw new Error(`bearer ${BOTH.PONTIX_OTHER_TOKEN} rejected`);
      } })],
      { env: { ...BOTH } },
    );

    const broken = modules().find((module) => module.id === "other");
    expect(broken?.problem).toBe("[internal_error] The adapter failed unexpectedly. Check the server logs.");
    expect(JSON.stringify(modules())).not.toContain("other-token");
  });

  it("takes the credentials out of the environment once they are resolved", async () => {
    // resolveCredentials is a convention an adapter can ignore; removing the
    // variables turns "never read process.env directly" into a fact.
    const env: Record<string, string> = { ...BOTH };

    const { close } = await buildServer([buildAdapter(), otherAdapter()], { env });

    expect(env["PONTIX_FAKE_TOKEN"]).toBeUndefined();
    expect(env["PONTIX_OTHER_TOKEN"]).toBeUndefined();
    await close();
  });

  it("starts modules concurrently, so slow upstreams do not add up", async () => {
    let inFlight = 0;
    let peak = 0;
    /** Counts how many modules are inside session setup at the same moment. */
    const observed = (base: Adapter<FakeSession>): Adapter<FakeSession> =>
      defineAdapter<FakeSession>({
        ...base,
        async createSession(context: AdapterContext): Promise<FakeSession> {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((tick) => setTimeout(tick, 20));
          inFlight -= 1;
          return await base.createSession(context);
        },
      });

    const { close } = await buildServer([observed(buildAdapter()), observed(otherAdapter())], {
      env: { ...BOTH },
    });

    // Both were in their session setup at the same moment.
    expect(peak).toBe(2);
    await close();
  });

  it("closes every module even when one refuses to close", async () => {
    const base = otherAdapter();
    const stubborn = defineAdapter<FakeSession>({
      ...base,
      async createSession(context: AdapterContext): Promise<FakeSession> {
        const session = await base.createSession(context);
        return {
          ...session,
          async close() {
            throw new Error("this module will not let go");
          },
        };
      },
    });

    const { close } = await buildServer([buildAdapter(), stubborn], { env: { ...BOTH } });

    // A module that throws on close must not keep the process from exiting.
    await expect(close()).resolves.toBeUndefined();
  });

  it("refuses to serve nothing at all", async () => {
    await expect(buildServer([], { env: { ...BOTH } })).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("buildServer", () => {
  it("exposes a read-only tool under <adapterId>.<toolName> with the adapter's own input schema", async () => {
    const client = await connect(buildAdapter());

    const { tools } = await client.listTools();
    const search = tools.find((tool) => tool.name === "fake_search_items");

    expect(search).toBeDefined();
    expect(search?.description).toBe("Search items by free text.");
    // The regression this file exists for: the schema the adapter declared has
    // to survive registration, not be replaced by an empty or derived one.
    expect(search?.inputSchema.properties).toMatchObject({
      query: { type: "string", description: "What to look for" },
    });
    expect(search?.inputSchema.required).toEqual(["query"]);
  });

  it("leaves write-capable tools unregistered by default", async () => {
    const client = await connect(buildAdapter());

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(["fake_search_items", "pontix_status"]);
  });

  it("leaves out a tool that returns other people's data until the operator opts in", async () => {
    // Read-only is not the whole question. A padel match carries three other
    // players' names, emails and phone numbers, and what a tool returns goes
    // to a model provider — often outside the EU. That is the operator's call
    // to make, not a default to inherit.
    const client = await connect(buildAdapter());

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).not.toContain("fake_list_other_people");
  });

  it("registers it once the operator says so", async () => {
    const client = await connect(buildAdapter(), { allowThirdPartyData: true });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toContain("fake_list_other_people");
  });

  it("keeps the two gates independent", async () => {
    // Allowing writes must not quietly allow third-party data, nor the other
    // way round: they are different decisions about different risks.
    const writes = await connect(buildAdapter(), { allowWrites: true });
    expect((await writes.listTools()).tools.map((t) => t.name)).not.toContain(
      "fake_list_other_people",
    );

    const others = await connect(buildAdapter(), { allowThirdPartyData: true });
    expect((await others.listTools()).tools.map((t) => t.name)).not.toContain(
      "fake_erase_everything",
    );
  });

  it("reports a tool it left out as left out, so status matches what is served", async () => {
    const client = await connect(buildAdapter());

    const result = await client.callTool({ name: "pontix_status", arguments: {} });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(JSON.parse(block?.text ?? "{}").modules[0].tools).not.toContain(
      "fake_list_other_people",
    );
  });

  it("registers write-capable tools only when the operator opts in", async () => {
    const client = await connect(buildAdapter(), { allowWrites: true });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "fake_erase_everything",
      "fake_search_items",
      "pontix_status",
    ]);
  });

  it("rejects input that does not match the declared schema without running the tool", async () => {
    const search = vi.fn(async () => ({ hits: 0 }));
    const client = await connect(buildAdapter({ search }));

    const result = await client.callTool({ name: "fake_search_items", arguments: { query: "" } });

    expect(result.isError).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it("serves a second identical call from the cache when cacheTtlMs is declared", async () => {
    const search = vi.fn(async () => ({ hits: 1 }));
    const client = await connect(buildAdapter({ search }));

    await client.callTool({ name: "fake_search_items", arguments: { query: "bici" } });
    await client.callTool({ name: "fake_search_items", arguments: { query: "bici" } });

    expect(search).toHaveBeenCalledTimes(1);
  });

  it("reports a PontixError by code and keeps unknown failures opaque", async () => {
    const client = await connect(
      buildAdapter({
        search: async () => {
          throw new PontixError("upstream_changed", "listing shape no longer parses");
        },
      }),
    );

    const result = await client.callTool({ name: "fake_search_items", arguments: { query: "x" } });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "[upstream_changed] listing shape no longer parses" },
    ]);
  });

  it("never surfaces the message of a non-Pontix failure", async () => {
    const client = await connect(
      buildAdapter({
        search: async () => {
          throw new Error(`bearer ${ENV.PONTIX_FAKE_TOKEN} rejected`);
        },
      }),
    );

    const result = await client.callTool({ name: "fake_search_items", arguments: { query: "x" } });

    expect(JSON.stringify(result.content)).not.toContain(ENV.PONTIX_FAKE_TOKEN);
    expect(result.content).toEqual([
      {
        type: "text",
        text: "[internal_error] The adapter failed unexpectedly. Check the server logs.",
      },
    ]);
  });

  it("refuses to start on a non-numeric PONTIX_RATE_LIMIT_RPM", async () => {
    // `??` only guards null and undefined, so Number("abc") used to reach the
    // limiter as NaN and spin the process in a hot loop with no output.
    await expect(
      buildServer([buildAdapter()], { env: { ...ENV, PONTIX_RATE_LIMIT_RPM: "abc" } }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeps serving, with pontix_status naming the problem, when no module can start", async () => {
    // Not a startup failure: a client handed "server failed" cannot see why,
    // while a running hub answers pontix_status. The HTTP hub always did this.
    const { server, close, modules } = await buildServer([buildAdapter()], { env: {} });
    try {
      expect(modules()).toEqual([expect.objectContaining({ id: buildAdapter().id, state: "unavailable" })]);
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(["pontix_status"]);
    } finally {
      await close();
    }
  });

  it("reports the given version as the server version", async () => {
    const { server, close } = await buildServer([buildAdapter()], { env: { ...ENV }, version: "1.2.3" });
    try {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
      expect(client.getServerVersion()).toMatchObject({ name: "pontix", version: "1.2.3" });
    } finally {
      await close();
    }
  });
});

describe("naming what --allow-writes opens", () => {
  /** `otherAdapter` only reads; this one also carries the write tool, so there are two to tell apart. */
  function otherWithWrites(): Adapter<FakeSession> {
    return defineAdapter<FakeSession>({ ...otherAdapter(), tools: buildAdapter().tools });
  }

  /** What a client sees, across both modules, without the status tool. */
  async function served(allowWrites: ServeOptions["allowWrites"]): Promise<string[]> {
    const { server, close } = await buildServer([buildAdapter(), otherWithWrites()], {
      env: { ...BOTH },
      allowWrites,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    openConnections.push(async () => {
      await client.close();
      await close();
    });
    const { tools } = await client.listTools();
    return tools.map((tool) => tool.name).filter((name) => name.endsWith("_erase_everything")).sort();
  }

  it("keeps bare allowWrites meaning every write tool in every module", async () => {
    // Backward compatibility, pinned end to end: `true` is what `--allow-writes`
    // has always meant, and no module or tool is named by it.
    expect(await served(true)).toEqual(["fake_erase_everything", "other_erase_everything"]);
  });

  it("registers no write tool by default", async () => {
    expect(await served(undefined)).toEqual([]);
  });

  it("opens one module's write tools when it is named by id, and not another's", async () => {
    expect(await served(["other"])).toEqual(["other_erase_everything"]);
  });

  it("opens one tool when it is named by its qualified name", async () => {
    expect(await served(["fake_erase_everything"])).toEqual(["fake_erase_everything"]);
  });

  it("accepts a module id and a qualified name together", async () => {
    expect(await served(["fake", "other_erase_everything"])).toEqual([
      "fake_erase_everything",
      "other_erase_everything",
    ]);
  });

  it("reports in status exactly the tools it registered", async () => {
    // `registrable` is read twice, once to register and once to report. This is
    // the test that notices if they ever stop being the same answer.
    const { server, modules, close } = await buildServer([buildAdapter(), otherWithWrites()], {
      env: { ...BOTH },
      allowWrites: ["other_erase_everything"],
    });
    openConnections.push(close);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    openConnections.push(() => client.close());

    const registered = (await client.listTools()).tools
      .map((tool) => tool.name)
      .filter((name) => name !== "pontix_status")
      .sort();
    const reported = modules().flatMap((entry) => entry.tools).sort();

    expect(reported).toEqual(registered);
    expect(reported).toContain("other_erase_everything");
    expect(reported).not.toContain("fake_erase_everything");
  });

  describe("a name that opens nothing", () => {
    const adapters = [buildAdapter(), otherWithWrites()];

    it("is reported, because a typo would otherwise grant nothing and say nothing", () => {
      expect(unmatchedWriteGrants(adapters, { allowWrites: ["fake", "ohter", "fake_erase_everythin"] })).toEqual([
        "ohter",
        "fake_erase_everythin",
      ]);
    });

    it("is not reported when it names an installed module or a known tool", () => {
      expect(
        unmatchedWriteGrants(adapters, { allowWrites: ["fake", "other_erase_everything"] }),
      ).toEqual([]);
    });

    it("has nothing to report for the bare flag or for no flag", () => {
      expect(unmatchedWriteGrants(adapters, { allowWrites: true })).toEqual([]);
      expect(unmatchedWriteGrants(adapters, { allowWrites: false })).toEqual([]);
      expect(unmatchedWriteGrants(adapters, {})).toEqual([]);
    });

    it("is said on the server's log when it starts", async () => {
      const written: string[] = [];
      const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      });
      try {
        const { close } = await buildServer([buildAdapter()], {
          env: { ...ENV },
          allowWrites: ["fak"],
        });
        openConnections.push(close);
      } finally {
        spy.mockRestore();
      }

      const line = written.map((text) => text.trim()).find((text) => text.includes('"fak"'));
      expect(line).toBeDefined();
      expect(JSON.parse(line ?? "{}")).toMatchObject({ level: "warn" });
    });
  });
});

describe("a permissions rule that names no tool", () => {
  const rules = (value: unknown) => parsePermissions(value).policy;

  it("is reported for a deny and for a grant, and a deny matches the own and the prefixed name", () => {
    const adapters = [buildAdapter()];

    expect(
      unmatchedRuleTools(
        adapters,
        rules({
          fake: {
            deny: [{ tool: "search_items" }, { tool: "fake_search_items" }, { tool: "serach_items" }, { access: "write" }, { tool: "fake_nope", account: "work" }],
            allowWrites: [{ tool: "erase_everything", account: "work" }, { tool: "fake_erase_everything", account: "work" }, { tool: "erase", account: "@primary" }],
          },
        }),
      ),
    ).toEqual([
      "fake.deny: serach_items",
      "fake.deny: fake_nope",
      // A grant takes the tool's own name only, so the prefixed one grants nothing and is said.
      "fake.allowWrites: fake_erase_everything",
      "fake.allowWrites: erase",
    ]);
  });

  it("leaves alone a connector that is not loaded, one whose rules cannot be read, and no policy", () => {
    const adapters = [buildAdapter()];

    expect(unmatchedRuleTools(adapters, rules({ elsewhere: { deny: [{ tool: "x" }] } }))).toEqual([]);
    expect(unmatchedRuleTools(adapters, rules({ fake: { deny: "no" } }))).toEqual([]);
    expect(unmatchedRuleTools(adapters, rules("no"))).toEqual([]);
    expect(unmatchedRuleTools(adapters, undefined)).toEqual([]);
  });

  it("is said once on the server's log: at start, and again only for what is new when the rules change", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    const said = () => written.filter((text) => text.includes("matches nothing")).map((text) => (JSON.parse(text) as { rules: string }).rules);
    try {
      const { close, setPermissions } = await buildServer([buildAdapter()], {
        env: { ...ENV },
        permissions: rules({ fake: { deny: [{ tool: "serach_items" }] } }),
      });
      openConnections.push(close);
      expect(said()).toEqual(["fake.deny: serach_items"]);

      await setPermissions(rules({ fake: { deny: [{ tool: "serach_items" }, { tool: "eraze" }] } }));
      await setPermissions(rules({ fake: { deny: [{ tool: "serach_items" }, { tool: "eraze" }] } }));

      expect(said()).toEqual(["fake.deny: serach_items", "fake.deny: eraze"]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("picking up a changed password without restarting the client", () => {
  /** Answers with whatever password its session logged in with. */
  function tellsItsPassword(): Adapter<AdapterSession> {
    const whoami = defineTool<AdapterSession & { password: string }, z.ZodObject<Record<string, never>>>({
      name: "whoami",
      description: "Reports the credential this session holds.",
      input: z.object({}),
      readOnly: true,
      async execute(session) {
        return { password: session.password };
      },
    });

    return defineAdapter<AdapterSession & { password: string }>({
      id: "probe",
      displayName: "Probe",
      homepage: "https://example.test",
      sourceKind: "private_api",
      category: "other",
      credentials: {
        fields: [
          { name: "password", env: "PONTIX_PROBE_PASSWORD", description: "", secret: true, required: true },
        ],
      },
      tools: [whoami],
      async createSession(context) {
        return {
          password: context.credentials["password"] as string,
          async healthcheck() {},
          async close() {},
        };
      },
    }) as unknown as Adapter<AdapterSession>;
  }

  it("serves the new credential to the next call, with no restart anywhere", async () => {
    // The whole point, end to end: a real store on disk, a real file change,
    // and the same connected client asking twice. Nothing in the MCP protocol
    // happens — the module stays registered and its tools do not change, only
    // the session behind them.
    const dir = mkdtempSync(join(tmpdir(), "conduit-reload-"));
    const secretsPath = join(dir, "secrets.json");
    const key = "0123456789abcdef0123456789abcdef";
    SecretStore.open(secretsPath, key).set("probe", "password", "first");

    const { server, close } = await buildServer([tellsItsPassword()], {
      env: {},
      secretsPath,
      secretKey: key,
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    try {
      const before = await client.callTool({ name: "probe_whoami", arguments: {} });
      expect(JSON.parse(((before.content as { text: string }[])[0] as { text: string }).text)).toEqual({
        password: "first",
      });

      // What the panel does when somebody presses Save.
      SecretStore.open(secretsPath, key).set("probe", "password", "second");

      // The watcher polls; this is the only place in the suite that waits, and
      // it waits because the watcher is the mechanism under test.
      await new Promise((done) => setTimeout(done, 3_000));

      const after = await client.callTool({ name: "probe_whoami", arguments: {} });
      expect(JSON.parse(((after.content as { text: string }[])[0] as { text: string }).text)).toEqual({
        password: "second",
      });
    } finally {
      await client.close();
      await close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
