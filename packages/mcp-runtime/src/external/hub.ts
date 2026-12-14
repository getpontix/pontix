import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { PontixError, type Logger, type McpServerConfig, type McpStdioServerConfig } from "@pontix/core";
import { openStore } from "../credentials.js";
import type { ServeOptions } from "../options.js";
import type { StatusReporter } from "../report.js";
import type { UpstreamClient, UpstreamTool } from "./client.js";
import { errorResult, forwardCall, selectProxyTools, type ProxiedTool, type SkippedTool } from "./proxy-tools.js";
import { createStdioSupervisor, type ReadyListener, type StdioServerDeps, type SupervisorStatus } from "./supervisor.js";

/**
 * The external servers a running Pontix is connected to, and the tools of theirs
 * it serves (issue #176, Joining the registry and list_changed handling).
 *
 * One hub per process, shared by every connected client, the way the started
 * connector modules are. It holds the connections and the last tool list each
 * server gave; which of those tools a client sees is recomputed from that on
 * every request (`proxy-tools.ts`), so there is nothing per client to keep in
 * step. What the hub does tell the host is *when the answer changed*, so the
 * host can send `tools/list_changed` to each client.
 *
 * Every method that changes the set of servers is meant to be run through the
 * host's one queue, next to the connector changes.
 */

/** What the hub needs of a supervisor, so a test can stand in for one. */
export interface SupervisorLike {
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly status: SupervisorStatus;
  readonly client: UpstreamClient | undefined;
  onReady(listener: ReadyListener): () => void;
}

export interface ExternalHubDeps {
  readonly logger: Pick<Logger, "info" | "warn">;
  /** Read at every selection, so a host whose options change is followed. */
  readonly options: Pick<ServeOptions, "allowWrites">;
  readonly reporter?: StatusReporter | undefined;
  /** The tool names connectors and Pontix itself already serve: a proxied tool never takes one. */
  readonly reserved: () => ReadonlySet<string>;
  /** The served tool list changed; tell every connected client. */
  readonly onChange: () => void;
  /** Throws when the server cannot be set up at all, which the hub reports as its problem. */
  readonly createSupervisor: (id: string, config: McpStdioServerConfig) => SupervisorLike;
}

export interface ExternalServerStatus {
  readonly id: string;
  readonly state: SupervisorStatus["state"];
  /** Why it is not serving. Already scrubbed by whoever raised it. */
  readonly problem?: string;
  /** The proxied names being served now. */
  readonly tools: readonly string[];
}

interface Entry {
  readonly id: string;
  config: McpServerConfig;
  /** Everything about the config that needs a new connection when it changes. */
  readonly key: string;
  readonly supervisor?: SupervisorLike;
  readonly problem?: string;
  upstream: readonly UpstreamTool[];
  /** Orders re-lists: an older answer that lands late is dropped. */
  listing: number;
  stopReady?: () => void;
  stopChanged?: () => void;
}

export class ExternalHub {
  private readonly entries = new Map<string, Entry>();
  private served = "[]";
  private loggedSkips = new Set<string>();

  constructor(private readonly deps: ExternalHubDeps) {}

  /**
   * Makes exactly these servers the ones connected.
   *
   * Resolves once connections that are no longer wanted are closed. New ones are
   * started but not waited for: an install or a slow upstream must not hold up
   * the host's own startup past its client's `initialize` timeout, and their
   * tools arrive when each server is ready.
   */
  async setServers(servers: Readonly<Record<string, McpServerConfig>>, connectorIds: ReadonlySet<string>): Promise<void> {
    const wanted = Object.entries(servers).filter(([, config]) => config.enabled);
    const wantedKeys = new Map(wanted.map(([id, config]) => [id, restartKey(config)]));
    for (const entry of [...this.entries.values()]) {
      if (wantedKeys.get(entry.id) !== entry.key) await this.drop(entry);
    }
    for (const [id, config] of wanted) {
      const existing = this.entries.get(id);
      if (existing !== undefined) {
        // Only the owner's tool choices differ: same connection, new selection.
        existing.config = config;
        continue;
      }
      this.add(id, config, connectorIds);
    }
    this.announce();
  }

  /** The proxied tools to list, with every collision already left out. */
  definitions(): readonly Tool[] {
    return this.effective().exposed.map((tool) => tool.definition);
  }

  has(name: string): boolean {
    return this.effective().exposed.some((tool) => tool.name === name);
  }

  async call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const tool = this.effective().exposed.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      return errorResult(new PontixError("upstream_changed", `The tool ${name} is no longer offered.`));
    }
    const startedAt = Date.now();
    // Never the arguments and never the result: only what happened.
    const record = (outcome: "ok" | "error", error?: unknown): void => {
      this.deps.reporter?.record({
        at: startedAt,
        module: tool.serverId,
        tool: tool.name,
        source: "mcp-server",
        outcome,
        durationMs: Date.now() - startedAt,
        ...(error instanceof PontixError ? { code: error.code } : {}),
        ...(error === undefined ? {} : { detail: errorResult(error).content[0]?.text ?? "" }),
      });
    };
    try {
      const result = await forwardCall(tool, this.entries.get(tool.serverId)?.supervisor?.client, args);
      record("ok");
      return result as CallToolResult;
    } catch (error) {
      record("error", error);
      return errorResult(error);
    }
  }

  statuses(): ExternalServerStatus[] {
    const exposed = this.effective().exposed;
    return [...this.entries.values()].map((entry) => {
      const status = entry.supervisor?.status;
      const problem = entry.problem ?? status?.error?.message;
      return {
        id: entry.id,
        state: status?.state ?? "unavailable",
        ...(problem === undefined ? {} : { problem }),
        tools: exposed.filter((tool) => tool.serverId === entry.id).map((tool) => tool.name),
      };
    });
  }

  /**
   * Starts again every server that gave up (a missing secret is not retried by
   * itself). For when something it was waiting for may have appeared.
   */
  retryUnavailable(): void {
    for (const entry of this.entries.values()) {
      const status = entry.supervisor?.status;
      if (status?.state === "unavailable" && status.retryAt === undefined) void entry.supervisor?.start().catch(() => undefined);
    }
  }

  /**
   * Tells the host when what a client would be offered is not what it was last
   * told: after a re-list, a change to the owner's choices, or a connector
   * taking or giving back a name. Safe to call whenever something might have changed.
   */
  announce(): void {
    const { exposed, skipped } = this.effective();
    this.logSkips(skipped);
    const now = JSON.stringify(exposed.map((tool) => tool.definition));
    if (now === this.served) return;
    this.served = now;
    this.deps.onChange();
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.entries.values()].map((entry) => this.drop(entry)));
  }

  private add(id: string, config: McpServerConfig, connectorIds: ReadonlySet<string>): void {
    const key = restartKey(config);
    const failed = (problem: string): void => {
      this.deps.logger.warn("mcp server unavailable", { server: id, problem });
      this.entries.set(id, { id, config, key, problem, upstream: [], listing: 0 });
    };
    if (connectorIds.has(id)) return failed("its id is the id of a connector");
    if (config.transport !== "stdio") return failed("remote servers are not supported yet");

    let supervisor: SupervisorLike;
    try {
      supervisor = this.deps.createSupervisor(id, config);
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
    const entry: Entry = { id, config, key, supervisor, upstream: [], listing: 0 };
    // Each reconnect is a new client, so the subscription to its list changes is
    // made again and the list is read again: tools that appeared or went while
    // the server was away show up here.
    entry.stopReady = supervisor.onReady((client) => {
      entry.stopChanged?.();
      entry.stopChanged = client.onToolsChanged(() => void this.relist(entry, client));
      void this.relist(entry, client);
    });
    this.entries.set(id, entry);
    void supervisor.start().catch(() => undefined);
  }

  private async relist(entry: Entry, client: UpstreamClient): Promise<void> {
    const order = ++entry.listing;
    try {
      const tools = await client.listTools();
      // A newer re-list, or a server dropped meanwhile, has the last word.
      if (order !== entry.listing || this.entries.get(entry.id) !== entry) return;
      entry.upstream = tools;
    } catch (error) {
      this.deps.logger.warn("could not list an mcp server's tools", {
        server: entry.id,
        problem: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.announce();
  }

  private async drop(entry: Entry): Promise<void> {
    this.entries.delete(entry.id);
    entry.listing++;
    entry.stopReady?.();
    entry.stopChanged?.();
    await entry.supervisor?.stop();
  }

  private effective(): { exposed: ProxiedTool[]; skipped: SkippedTool[] } {
    const taken = new Set(this.deps.reserved());
    const exposed: ProxiedTool[] = [];
    const skipped: SkippedTool[] = [];
    for (const entry of this.entries.values()) {
      const selection = selectProxyTools({
        serverId: entry.id,
        upstream: entry.upstream,
        tools: entry.config.tools,
        taken,
        options: this.deps.options,
      });
      for (const tool of selection.exposed) taken.add(tool.name);
      exposed.push(...selection.exposed);
      skipped.push(...selection.skipped);
    }
    return { exposed, skipped };
  }

  /** Each skip is said once, when it starts, not at every request. */
  private logSkips(skipped: readonly SkippedTool[]): void {
    const now = new Set(skipped.map((skip) => `${skip.serverId}\0${skip.upstreamName}\0${skip.reason}`));
    for (const skip of skipped) {
      const key = `${skip.serverId}\0${skip.upstreamName}\0${skip.reason}`;
      if (this.loggedSkips.has(key)) continue;
      this.deps.logger.warn("skipping a proxied tool", { server: skip.serverId, tool: skip.upstreamName, reason: skip.reason });
    }
    this.loggedSkips = now;
  }
}

/** The part of a config a connection depends on. `tools` and `writeConsent` are choices, not connection. */
function restartKey(config: McpServerConfig): string {
  const { tools: _tools, writeConsent: _consent, ...connection } = config;
  return JSON.stringify(connection);
}

/**
 * The factory for the stdio servers `startModules` runs, or one that refuses
 * every server with `reason` when there is nowhere to install them.
 */
export function stdioSupervisors(
  deps: Omit<StdioServerDeps, "rootDir"> & { readonly rootDir: string | undefined },
): ExternalHubDeps["createSupervisor"] {
  return (id, config) => {
    const { rootDir, ...rest } = deps;
    if (rootDir === undefined) {
      throw new PontixError("invalid_input", "Set PONTIX_DATA_DIR (or PONTIX_MCP_SERVERS_DIR) so MCP servers have somewhere to be installed.");
    }
    return createStdioSupervisor(id, config, {
      ...rest,
      rootDir,
      supervisor: {
        ...rest.supervisor,
        ...(config.limits?.callTimeoutMs === undefined ? {} : { client: { callTimeoutMs: config.limits.callTimeoutMs } }),
      },
    });
  };
}

/**
 * Reads `mcp.<id>.<name>` from the credential store: module `<id>`, field `<name>`.
 *
 * The store is opened afresh for each read, so a secret saved in the panel is
 * what the next start of a server uses. An id that is also a connector's
 * resolves nothing, so a server can never read a connector's credentials by
 * borrowing its name. A name the store cannot hold (it keeps letters, digits
 * and underscores) simply is not found, which the launch reports as a secret
 * that is not set.
 */
export function mcpSecretResolver(
  options: Pick<ServeOptions, "secretsPath" | "secretKey">,
  isConnector: (id: string) => boolean,
): (key: string) => string | undefined {
  return (key) => {
    const match = /^mcp\.([a-z][a-z0-9-]*)\.(.+)$/.exec(key);
    if (match === null || isConnector(match[1]!)) return undefined;
    return openStore(options).source?.get(match[1]!, match[2]!);
  };
}
