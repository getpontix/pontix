import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  defineAdapter,
  defineTool,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type RateLimiter,
} from "@pontix/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { serveHttp } from "./http.js";
import type { ServeOptions } from "./options.js";
import { buildServer } from "./server.js";

/**
 * Switching modules on and off while the server runs, seen the way a client
 * sees it: through the tool list and the `tools/list_changed` notification.
 */

interface Probe {
  readonly adapter: Adapter<AdapterSession>;
  /** Sessions opened and closed so far. */
  readonly opened: () => number;
  readonly closed: () => number;
  /** The limiter each session was handed. */
  readonly limiters: RateLimiter[];
}

function fakeModule(
  id: string,
  hooks: { search?: () => Promise<unknown>; healthcheck?: () => Promise<void> } = {},
): Probe {
  let opened = 0;
  let closed = 0;
  const limiters: RateLimiter[] = [];

  const search = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "search",
    description: "Search.",
    input: z.object({}),
    readOnly: true,
    async execute() {
      return hooks.search ? await hooks.search() : { ok: true };
    },
  });
  const erase = defineTool<AdapterSession, z.ZodObject<Record<string, never>>>({
    name: "erase",
    description: "Writes upstream.",
    input: z.object({}),
    readOnly: false,
    async execute() {
      return { erased: true };
    },
  });

  const env = `PONTIX_${id.toUpperCase()}_TOKEN`;
  const adapter = defineAdapter<AdapterSession>({
    id,
    displayName: id,
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [{ name: "token", env, description: "Token", secret: true, required: true }],
    },
    tools: [search, erase],
    async createSession(context: AdapterContext): Promise<AdapterSession> {
      opened += 1;
      limiters.push(context.limiter);
      return {
        async healthcheck() {
          await hooks.healthcheck?.();
        },
        async close() {
          closed += 1;
        },
      };
    },
  });
  return { adapter, opened: () => opened, closed: () => closed, limiters };
}

const env = () => ({ PONTIX_ALPHA_TOKEN: "a", PONTIX_BETA_TOKEN: "b" });

const teardown: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(teardown.splice(0).map((close) => close()));
});

async function serve(
  adapters: Array<Probe | Adapter<AdapterSession>>,
  options: ServeOptions = {},
): Promise<{ client: Client; changes: () => number; setEnabled: (ids: string[]) => Promise<void>; names: () => Promise<string[]> }> {
  const built = await buildServer(
    adapters.map((entry) => ("adapter" in entry ? entry.adapter : entry)),
    { env: env(), ...options },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  let changes = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    changes += 1;
  });
  await Promise.all([built.server.connect(serverTransport), client.connect(clientTransport)]);
  teardown.push(async () => {
    await client.close();
    await built.close();
  });
  return {
    client,
    changes: () => changes,
    setEnabled: built.setEnabled,
    names: async () => (await client.listTools()).tools.map((tool) => tool.name).sort(),
  };
}

describe("switching a module on while the server runs", () => {
  it("shows its tools to a connected client, which is told", async () => {
    const alpha = fakeModule("alpha");
    const beta = fakeModule("beta");
    const served = await serve([alpha, beta], { enabled: ["alpha"] });

    expect(await served.names()).toEqual(["alpha_search", "pontix_status"]);
    expect(beta.opened()).toBe(0);

    await served.setEnabled(["alpha", "beta"]);

    await vi.waitFor(() => expect(served.changes()).toBeGreaterThan(0));
    expect(await served.names()).toEqual(["alpha_search", "beta_search", "pontix_status"]);
    const called = await served.client.callTool({ name: "beta_search", arguments: {} });
    expect(called.isError).toBeFalsy();
  });

  it("still applies the write gate to a module switched on later", async () => {
    const served = await serve([fakeModule("alpha"), fakeModule("beta")], { enabled: ["alpha"] });

    await served.setEnabled(["alpha", "beta"]);

    expect(await served.names()).not.toContain("beta_erase");
  });

  it("opens no session for a module that was never switched on", async () => {
    const beta = fakeModule("beta");
    await serve([fakeModule("alpha"), beta], { enabled: ["alpha"] });

    expect(beta.opened()).toBe(0);
  });

  it("reports the current set in the status tool", async () => {
    const served = await serve([fakeModule("alpha"), fakeModule("beta")], { enabled: ["alpha"] });
    const ids = async () => {
      const result = await served.client.callTool({ name: "pontix_status", arguments: {} });
      const [first] = result.content as Array<{ text: string }>;
      return (JSON.parse(first?.text ?? "{}") as { modules: Array<{ id: string }> }).modules.map((m) => m.id);
    };

    expect(await ids()).toEqual(["alpha"]);
    await served.setEnabled(["beta"]);
    expect(await ids()).toEqual(["beta"]);
  });
});

describe("switching a module off while the server runs", () => {
  it("takes its tools away and tells the client", async () => {
    const served = await serve([fakeModule("alpha"), fakeModule("beta")]);
    expect(await served.names()).toContain("beta_search");

    await served.setEnabled(["alpha"]);

    await vi.waitFor(() => expect(served.changes()).toBeGreaterThan(0));
    expect(await served.names()).toEqual(["alpha_search", "pontix_status"]);
  });

  it("lets a call already running finish, and closes the session after it", async () => {
    let release: (value: unknown) => void = () => undefined;
    const beta = fakeModule("beta", { search: () => new Promise((done) => (release = done)) });
    const served = await serve([fakeModule("alpha"), beta]);

    const running = served.client.callTool({ name: "beta_search", arguments: {} });
    await vi.waitFor(() => expect(beta.opened()).toBe(1));
    // Let the call reach the adapter before the module goes.
    await new Promise((done) => setTimeout(done, 20));

    await served.setEnabled(["alpha"]);
    expect(await served.names()).not.toContain("beta_search");
    expect(beta.closed()).toBe(0);

    release({ answer: 42 });
    const result = await running;
    expect(result.isError).toBeFalsy();
    await vi.waitFor(() => expect(beta.closed()).toBe(1));
  });

  it("keeps a module's rate limiter across being switched off and on", async () => {
    const beta = fakeModule("beta");
    const served = await serve([fakeModule("alpha"), beta]);

    await served.setEnabled(["alpha"]);
    await served.setEnabled(["alpha", "beta"]);

    expect(beta.opened()).toBe(2);
    expect(beta.limiters[1]).toBe(beta.limiters[0]);
  });
});

describe("serving no modules", () => {
  it("starts with an empty list and offers only the status tool", async () => {
    const served = await serve([fakeModule("alpha")], { enabled: [] });

    expect(await served.names()).toEqual(["pontix_status"]);
    await served.setEnabled(["alpha"]);
    expect(await served.names()).toEqual(["alpha_search", "pontix_status"]);
  });
});

describe("a module that fails to start when switched on", () => {
  it("is reported unavailable, then served once it comes up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let healthy = false;
    const beta = fakeModule("beta", {
      healthcheck: async () => {
        if (!healthy) throw new Error("upstream is down");
      },
    });
    const served = await serve([fakeModule("alpha"), beta], { enabled: ["alpha"] });

    await served.setEnabled(["alpha", "beta"]);
    expect(await served.names()).toEqual(["alpha_search", "pontix_status"]);
    const status = await served.client.callTool({ name: "pontix_status", arguments: {} });
    const [first] = status.content as Array<{ text: string }>;
    expect(first?.text).toContain("\"state\": \"unavailable\"");

    healthy = true;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await served.names()).toEqual(["alpha_search", "beta_search", "pontix_status"]);
  });
});

describe("over HTTP", () => {
  it("reaches sessions already open and builds new ones from the current set", async () => {
    const hub = await serveHttp([fakeModule("alpha").adapter, fakeModule("beta").adapter], {
      env: env(),
      port: 0,
      enabled: ["alpha"],
    });
    const { port } = await hub.listen();
    teardown.push(() => hub.close());

    const connect = async (): Promise<Client> => {
      const client = new Client({ name: "http", version: "0.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
      await client.connect(transport as unknown as Parameters<Client["connect"]>[0]);
      teardown.push(() => client.close());
      return client;
    };
    const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name).sort();

    const early = await connect();
    expect(await names(early)).toEqual(["alpha_search", "pontix_status"]);

    await hub.setEnabled(["alpha", "beta"]);

    expect(await names(early)).toContain("beta_search");
    expect(await names(await connect())).toContain("beta_search");

    await hub.setEnabled(["alpha"]);
    expect(await names(early)).not.toContain("beta_search");
    expect(await names(await connect())).not.toContain("beta_search");
  });
});
