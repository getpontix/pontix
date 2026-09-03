import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ConduitError,
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildServer, type ServeOptions } from "./server.js";

/**
 * These tests drive the runtime through a real MCP client over an in-memory
 * transport, because the thing worth protecting is what a client actually
 * sees: tool names, the input schema, the write gate, and error text. A test
 * that asserted against the SDK's internals would have passed while the
 * runtime handed the SDK a schema it could not read.
 */

const ENV = { CONDUIT_FAKE_TOKEN: "token-value" } as const;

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

  return defineAdapter<FakeSession>({
    id: "fake",
    displayName: "Fake",
    homepage: "https://example.test",
    sourceKind: "private_api",
    credentials: {
      fields: [
        {
          name: "token",
          env: "CONDUIT_FAKE_TOKEN",
          description: "Token for the fake service",
          secret: true,
          required: true,
        },
      ],
    },
    tools: [search, erase],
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
  const { server, close } = await buildServer(adapter, { env: { ...ENV }, ...options });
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

describe("buildServer", () => {
  it("exposes a read-only tool under <adapterId>.<toolName> with the adapter's own input schema", async () => {
    const client = await connect(buildAdapter());

    const { tools } = await client.listTools();
    const search = tools.find((tool) => tool.name === "fake.search_items");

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

    expect(tools.map((tool) => tool.name)).toEqual(["fake.search_items"]);
  });

  it("registers write-capable tools only when the operator opts in", async () => {
    const client = await connect(buildAdapter(), { allowWrites: true });

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "fake.erase_everything",
      "fake.search_items",
    ]);
  });

  it("rejects input that does not match the declared schema without running the tool", async () => {
    const search = vi.fn(async () => ({ hits: 0 }));
    const client = await connect(buildAdapter({ search }));

    const result = await client.callTool({ name: "fake.search_items", arguments: { query: "" } });

    expect(result.isError).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it("serves a second identical call from the cache when cacheTtlMs is declared", async () => {
    const search = vi.fn(async () => ({ hits: 1 }));
    const client = await connect(buildAdapter({ search }));

    await client.callTool({ name: "fake.search_items", arguments: { query: "bici" } });
    await client.callTool({ name: "fake.search_items", arguments: { query: "bici" } });

    expect(search).toHaveBeenCalledTimes(1);
  });

  it("reports a ConduitError by code and keeps unknown failures opaque", async () => {
    const client = await connect(
      buildAdapter({
        search: async () => {
          throw new ConduitError("upstream_changed", "listing shape no longer parses");
        },
      }),
    );

    const result = await client.callTool({ name: "fake.search_items", arguments: { query: "x" } });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "[upstream_changed] listing shape no longer parses" },
    ]);
  });

  it("never surfaces the message of a non-Conduit failure", async () => {
    const client = await connect(
      buildAdapter({
        search: async () => {
          throw new Error(`bearer ${ENV.CONDUIT_FAKE_TOKEN} rejected`);
        },
      }),
    );

    const result = await client.callTool({ name: "fake.search_items", arguments: { query: "x" } });

    expect(JSON.stringify(result.content)).not.toContain(ENV.CONDUIT_FAKE_TOKEN);
    expect(result.content).toEqual([
      {
        type: "text",
        text: "[internal_error] The adapter failed unexpectedly. Check the server logs.",
      },
    ]);
  });

  it("refuses to start on a non-numeric CONDUIT_RATE_LIMIT_RPM", async () => {
    // `??` only guards null and undefined, so Number("abc") used to reach the
    // limiter as NaN and spin the process in a hot loop with no output.
    await expect(
      buildServer(buildAdapter(), { env: { ...ENV, CONDUIT_RATE_LIMIT_RPM: "abc" } }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses to start when a required credential is missing", async () => {
    await expect(buildServer(buildAdapter(), { env: {} })).rejects.toMatchObject({
      code: "auth_required",
    });
  });
});
