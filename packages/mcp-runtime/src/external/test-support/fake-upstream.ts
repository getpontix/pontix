import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { McpHttpServerConfig, McpServerConfig, McpStdioServerConfig } from "@pontix/core";
import { UpstreamClient } from "../client.js";
import type { SupervisorLike } from "../hub.js";
import type { ReadyListener, SupervisorStatus } from "../supervisor.js";

/**
 * Test doubles for an external MCP server: a real SDK server on an in-memory
 * pipe behind a real `UpstreamClient`, so what the code under test sees is what
 * it would see from a child process, minus the child.
 */

export const tool = (name: string, extra: Partial<Tool> = {}): Tool => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object", properties: {} },
  ...extra,
});

export const readOnly = (name: string, extra: Partial<Tool> = {}): Tool =>
  tool(name, { annotations: { readOnlyHint: true }, ...extra });

export class FakeUpstream {
  tools: Tool[];
  readonly calls: { name: string; args: unknown }[] = [];
  /** How many of the next `tools/list` requests fail. */
  listFailures = 0;
  /** Secret values the client scrubs from upstream text, as a launch's resolved secrets are. */
  secrets: string[] = [];
  onCall: (name: string, args: unknown) => CallToolResult | Promise<CallToolResult> = () => ({ content: [{ type: "text", text: "ok" }] });
  private server: Server | undefined;

  constructor(tools: Tool[] = []) {
    this.tools = tools;
  }

  /** A new connection, as a reconnect makes: the same tool list behind a fresh server. */
  async connect(): Promise<UpstreamClient> {
    const server = new Server({ name: "fake-upstream", version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler(ListToolsRequestSchema, () => {
      if (this.listFailures > 0) {
        this.listFailures--;
        throw new Error("list failed");
      }
      return { tools: this.tools };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      this.calls.push({ name: request.params.name, args: request.params.arguments });
      return this.onCall(request.params.name, request.params.arguments);
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    this.server = server;
    const client = new UpstreamClient(() => clientSide, { serverId: "fake", secrets: this.secrets });
    await client.connect();
    return client;
  }

  /** The upstream tells its clients the list changed. */
  async announceChange(): Promise<void> {
    await this.server?.sendToolListChanged();
  }

  async close(): Promise<void> {
    await this.server?.close().catch(() => undefined);
  }
}

/** A supervisor whose connection is a `FakeUpstream`, and whose readiness the test controls. */
export class FakeSupervisor implements SupervisorLike {
  state: SupervisorStatus["state"] = "stopped";
  client: UpstreamClient | undefined;
  starts = 0;
  stops = 0;
  private readonly listeners = new Set<ReadyListener>();

  constructor(readonly upstream: FakeUpstream) {}

  get status(): SupervisorStatus {
    return { state: this.state };
  }

  onReady(listener: ReadyListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.starts++;
    await this.reconnect();
  }

  /** A drop and a reconnect: a new client, and every listener told. */
  async reconnect(): Promise<void> {
    await this.client?.close();
    this.client = await this.upstream.connect();
    this.state = "ready";
    for (const listener of this.listeners) listener(this.client);
  }

  /** Down, as after a dropped connection. */
  goDown(): void {
    this.state = "unavailable";
    this.client = undefined;
  }

  async stop(): Promise<void> {
    this.stops++;
    this.state = "stopped";
    await this.client?.close();
    this.client = undefined;
    await this.upstream.close();
  }
}

/** A factory handing out one fake supervisor per server id, keeping them to inspect. */
export function fakeSupervisors(upstreams: Record<string, FakeUpstream>): {
  readonly create: (id: string, config: McpServerConfig) => SupervisorLike;
  readonly made: Map<string, FakeSupervisor[]>;
} {
  const made = new Map<string, FakeSupervisor[]>();
  return {
    made,
    create: (id) => {
      const upstream = upstreams[id];
      if (upstream === undefined) throw new Error(`no fake upstream for ${id}`);
      const supervisor = new FakeSupervisor(upstream);
      made.set(id, [...(made.get(id) ?? []), supervisor]);
      return supervisor;
    },
  };
}

export function stdioConfig(extra: Partial<McpStdioServerConfig> = {}): McpStdioServerConfig {
  return { transport: "stdio", package: "@fake/mcp", version: "1.0.0", env: {}, enabled: true, tools: {}, ...extra };
}

export function httpConfig(extra: Partial<McpHttpServerConfig> = {}): McpHttpServerConfig {
  return { transport: "http", url: "https://example.test/mcp", headers: {}, enabled: true, tools: {}, ...extra };
}
