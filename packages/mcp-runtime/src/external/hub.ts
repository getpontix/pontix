import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { MCP_OAUTH_CLIENT, MCP_OAUTH_CLIENT_SECRET, MCP_OAUTH_TOKENS, PontixError, RateLimiter, SecretStore, mcpSecretModule, type Logger, type PontixErrorCode, type McpServerConfig } from "@pontix/core";
import { openStore } from "../credentials.js";
import type { ServeOptions } from "../options.js";
import type { StatusReporter } from "../report.js";
import type { UpstreamClient, UpstreamTool } from "./client.js";
import { accountRefusal, describeError, failure, recordedCaller, qualifiedToolName, toolRefusal, type Caller, type CatalogueTool, type FailureReason, type ToolResult } from "../engine/index.js";
import { DEFAULT_MAX_RESULT_BYTES, capResult } from "./result-cap.js";
import { forwardCall, selectProxyTools, type ProxiedTool, type SkippedTool } from "./proxy-tools.js";
import type { ReadOnlyMemory } from "./state.js";
import { createHttpSupervisor, type HttpServerDeps } from "./http.js";
import type { McpOAuthStore } from "./oauth.js";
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
  /** What `statuses()` would say may have changed: publish it. Called after every announce. */
  readonly onStatus?: () => void;
  /** Throws when the server cannot be set up at all, which the hub reports as its problem. */
  readonly createSupervisor: (id: string, config: McpServerConfig) => SupervisorLike;
  /** Where the names last seen read-only are kept between runs. Absent: remembered for this run only. */
  readonly memory?: ReadOnlyMemory | undefined;
  /** Injected so tests need no real waiting. Used for re-list retries. */
  readonly timers?: {
    readonly setTimeout: (fn: () => void, ms: number) => unknown;
    readonly clearTimeout: (handle: unknown) => void;
  };
}

/** Gaps before each retry of a failed `tools/list`; after the last, it waits for the next ready or list_changed. */
/** Design default for `limits.requestsPerMinute`. */
export const DEFAULT_REQUESTS_PER_MINUTE = 60;

export const RELIST_BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000];

export interface ExternalServerStatus {
  readonly id: string;
  readonly state: SupervisorStatus["state"];
  /** Why it is not serving. Already scrubbed by whoever raised it. */
  readonly problem?: string;
  /**
   * What kind of problem, when it is one the panel acts on: `sign_in_required`
   * (the owner has to sign in again) or `missing_secret`. Absent otherwise.
   */
  readonly problemCode?: string;
  /** The proxied names being served now. */
  readonly tools: readonly string[];
  /** Present while the server's tool list is unknown because listing it failed. */
  readonly listing?: string;
  /**
   * Upstream tool names the owner has to confirm again: enabled, but they may
   * write and no confirmation covers the tool as it is now (never confirmed, a
   * changed schema, annotations or description, or a tool that stopped being
   * read-only). Not served until they do. The runtime never edits `panel.json`;
   * the panel reads this and asks.
   */
  readonly needsConsent: readonly string[];
}

/**
 * How a call to an external tool ended, before it is put in any protocol's shape.
 * `result` is the upstream's, already cut to the server's size limit; a failure
 * carries the code and the mapped text, never a raw upstream payload.
 */
export type ExternalOutcome =
  | { readonly ok: true; readonly result: CallToolResult }
  | { readonly ok: false; readonly code: PontixErrorCode | "internal_error"; readonly message: string; readonly retryAfterMs?: number; readonly reason?: FailureReason };

function refused(error: unknown, reason?: FailureReason): ExternalOutcome {
  const known = error instanceof PontixError;
  return {
    ok: false,
    code: known ? error.code : "internal_error",
    message: describeError(error),
    ...(known && error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * An outcome as the engine's result. `data` is what the upstream structured, or
 * else its content blocks as they came: a caller that is not MCP still has to
 * be able to read a text, an image or a resource link.
 */
function toolResult(outcome: ExternalOutcome): ToolResult {
  if (!outcome.ok) {
    return {
      ok: false,
      error: { code: outcome.code, ...(outcome.retryAfterMs === undefined ? {} : { retryAfterMs: outcome.retryAfterMs }) },
      message: outcome.message,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
  }
  const { structuredContent, content } = outcome.result;
  const data = structuredContent ?? content;
  return { ok: true, data, json: JSON.stringify(data, null, 2), cached: false };
}

interface Entry {
  readonly id: string;
  config: McpServerConfig;
  /** Everything about the config that needs a new connection when it changes. */
  readonly key: string;
  readonly supervisor?: SupervisorLike;
  readonly problem?: string;
  upstream: readonly UpstreamTool[];
  /** Why the tool list is unknown, until a list succeeds. */
  listProblem?: string;
  relistRetries: number;
  /** Names seen read-only on a successful list, to notice one that stops being. */
  wasReadOnly: Set<string>;
  relistTimer?: unknown;
  /** Orders re-lists: an older answer that lands late is dropped. */
  listing: number;
  stopReady?: () => void;
  stopChanged?: () => void;
}

export class ExternalHub {
  private readonly entries = new Map<string, Entry>();
  private served = "[]";
  private loggedSkips = new Set<string>();
  /** What was last said about each server that could not be set up, so a standing problem is said once. */
  private readonly loggedProblems = new Map<string, string>();
  /** Set by `close()` for good: nothing after it starts a server or changes what is served. */
  private closed = false;
  private servers: Readonly<Record<string, McpServerConfig>> = {};
  private connectorIds: ReadonlySet<string> = new Set();
  /** Per server, for the life of the hub: switching a server off and on must not refill its budget. */
  private readonly limiters = new Map<string, { readonly perMinute: number; readonly limiter: RateLimiter }>();
  private readonly timers: NonNullable<ExternalHubDeps["timers"]>;

  constructor(private readonly deps: ExternalHubDeps) {
    this.timers = deps.timers ?? {
      setTimeout: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref();
        return handle;
      },
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  /**
   * Makes exactly these servers the ones connected.
   *
   * Resolves once connections that are no longer wanted are closed. New ones are
   * started but not waited for: an install or a slow upstream must not hold up
   * the host's own startup past its client's `initialize` timeout, and their
   * tools arrive when each server is ready.
   */
  async setServers(servers: Readonly<Record<string, McpServerConfig>>, connectorIds: ReadonlySet<string>): Promise<void> {
    if (this.closed) return;
    this.servers = servers;
    this.connectorIds = connectorIds;
    await this.apply();
  }

  /**
   * The connectors changed (one was added, removed or replaced). A server whose
   * id a connector now holds is stopped, and one that was refused for that id
   * comes back when the connector is gone. Never rejects.
   */
  async connectorsChanged(connectorIds: ReadonlySet<string>): Promise<void> {
    if (this.closed) return;
    const same = connectorIds.size === this.connectorIds.size && [...connectorIds].every((id) => this.connectorIds.has(id));
    if (same) return;
    this.connectorIds = connectorIds;
    await this.apply();
  }

  /** Never rejects, and always announces: a failure to stop one server must not leave the rest unapplied. */
  private async apply(): Promise<void> {
    try {
      const wanted = Object.entries(this.servers).filter(([, config]) => config.enabled);
      const wantedKeys = new Map(wanted.map(([id, config]) => [id, restartKey(config)]));
      const dropping: Entry[] = [];
      for (const entry of [...this.entries.values()]) {
        // A connector wins an id clash: a running server of that id is stopped.
        // An entry that never got a supervisor holds nothing, so it is simply
        // evaluated again below (a refusal may have lifted, a failure may have been transient).
        if (entry.supervisor === undefined) {
          this.entries.delete(entry.id);
          continue;
        }
        if (wantedKeys.get(entry.id) !== entry.key || this.connectorIds.has(entry.id)) dropping.push(entry);
      }
      const settled = await Promise.allSettled(dropping.map((entry) => this.drop(entry)));
      for (const [index, outcome] of settled.entries()) {
        if (outcome.status === "rejected") this.logStopFailure(dropping[index]!.id, outcome.reason);
      }
      // Closed while the drops were pending: starting anything now would leak a child past shutdown.
      if (this.closed) return;
      for (const [id, config] of wanted) {
        const existing = this.entries.get(id);
        if (existing !== undefined) {
          // Only the owner's tool choices differ: same connection, new selection.
          existing.config = config;
          continue;
        }
        this.add(id, config, this.connectorIds);
      }
      for (const id of [...this.loggedProblems.keys()]) if (!wantedKeys.has(id)) this.loggedProblems.delete(id);
    } finally {
      this.announce();
    }
  }

  /** The proxied tools to list, with every collision already left out. */
  definitions(): readonly Tool[] {
    return this.effective().exposed.map((tool) => tool.definition);
  }

  /**
   * Whether a call to this name is answered here: served tools, and tools that
   * need confirmation again, so a client that still holds the name gets a clear
   * refusal rather than "not found".
   */
  has(name: string): boolean {
    const { exposed, skipped } = this.effective();
    return exposed.some((tool) => tool.name === name) || skipped.some((skip) => skip.reason === "needs_consent" && qualifiedToolName(skip.serverId, skip.upstreamName) === name);
  }

  /** What an MCP client is answered: the outcome of `run` in MCP's own shape, which is all `proxy-handlers.ts` sees. */
  async call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const outcome = await this.run(name, args, { via: "mcp" });
    return outcome.ok ? outcome.result : { isError: true, content: [{ type: "text", text: outcome.message }] };
  }

  /**
   * The tools of the external servers as the catalogue lists them, selection and
   * name rules as `definitions()`. Each entry calls by name, so what the owner
   * has confirmed and what is offered is decided again at the call.
   */
  catalogue(): CatalogueTool[] {
    return this.effective().exposed.map((tool) => ({
      name: tool.name,
      source: "mcp-server",
      moduleId: tool.serverId,
      toolName: tool.upstreamName,
      description: tool.definition.description ?? "",
      readOnly: !tool.mayWrite,
      inputJsonSchema: tool.definition.inputSchema as Record<string, unknown>,
      invoke: async (raw, caller) => {
        // The upstream validates its own arguments; here only the shape every call needs.
        const args = raw === undefined ? {} : raw;
        if (typeof args !== "object" || args === null || Array.isArray(args)) {
          return failure(new PontixError("invalid_input", `Invalid arguments for ${tool.name}: input: expected an object`));
        }
        return toolResult(await this.run(tool.name, args as Record<string, unknown>, caller));
      },
    }));
  }

  /**
   * The one path a call to an external tool takes, whoever asked. Never throws:
   * what went wrong is in the outcome, with the code and the text that is safe
   * to show.
   */
  private async run(name: string, args: Record<string, unknown>, caller: Caller | undefined): Promise<ExternalOutcome> {
    // Decided against the tool as listed right now, not as it was when the client
    // saw it: a confirmation that stopped matching since is not honoured.
    const { exposed, skipped } = this.effective();
    const tool = exposed.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      if (skipped.some((skip) => skip.reason === "needs_consent" && qualifiedToolName(skip.serverId, skip.upstreamName) === name)) {
        return refused(
          new PontixError(
            "not_supported",
            `The tool ${name} may change things and the owner's confirmation no longer covers it (it changed, or was never confirmed). Ask the owner to confirm it again in the control panel; nothing was sent.`,
          ),
          "needs_consent",
        );
      }
      return refused(new PontixError("upstream_changed", `The tool ${name} is no longer offered.`), "unknown_tool");
    }
    const startedAt = Date.now();
    // Never the arguments and never the result: only what happened.
    const record = (outcome: "ok" | "error", error?: unknown): void => {
      this.deps.reporter?.record({
        at: startedAt,
        module: tool.serverId,
        tool: tool.name,
        source: "mcp-server",
        ...recordedCaller(caller),
        outcome,
        durationMs: Date.now() - startedAt,
        ...(error instanceof PontixError ? { code: error.code } : {}),
        ...(error === undefined ? {} : { detail: describeError(error) }),
      });
    };
    // A caller's own limits, before anything is sent. An external server has no
    // accounts, so a limit on accounts cannot be met and is a refusal too.
    const limit = caller?.restriction;
    if (limit !== undefined) {
      const out =
        toolRefusal(limit, { moduleId: tool.serverId, toolName: tool.upstreamName, name: tool.name, readOnly: !tool.mayWrite }) ??
        (limit.accountFilter(tool.serverId) === undefined ? undefined : accountRefusal());
      if (out !== undefined) {
        record("error", out);
        return refused(out, "token_scope");
      }
    }
    try {
      const entry = this.entries.get(tool.serverId);
      // The same polite wait connector calls get, and only for a call that will
      // really be sent: a server that is not ready answers at once.
      if (entry?.supervisor?.client !== undefined) await this.limiterFor(tool.serverId, entry.config.limits?.requestsPerMinute).acquire();
      const result = await forwardCall(tool, entry?.supervisor?.client, args);
      record("ok");
      return { ok: true, result: capResult(result as CallToolResult, entry?.config.limits?.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES) };
    } catch (error) {
      record("error", error);
      return refused(error);
    }
  }

  statuses(): ExternalServerStatus[] {
    const { exposed, skipped } = this.effective();
    return [...this.entries.values()].map((entry) => {
      const status = entry.supervisor?.status;
      const problem = entry.problem ?? status?.error?.message;
      const code = entry.problem === undefined ? status?.error?.code : undefined;
      return {
        id: entry.id,
        state: status?.state ?? "unavailable",
        ...(problem === undefined ? {} : { problem }),
        ...(code === "sign_in_required" || code === "missing_secret" ? { problemCode: code } : {}),
        tools: exposed.filter((tool) => tool.serverId === entry.id).map((tool) => tool.name),
        needsConsent: skipped.filter((skip) => skip.serverId === entry.id && skip.reason === "needs_consent").map((skip) => skip.upstreamName),
        ...(entry.listProblem === undefined ? {} : { listing: entry.listProblem }),
      };
    });
  }

  /**
   * Starts again every server that gave up (a missing secret is not retried by
   * itself). For when something it was waiting for may have appeared.
   */
  retryUnavailable(): void {
    if (this.closed) return;
    // A server that could not even be set up gets another go, as a retry of a transient failure.
    for (const entry of [...this.entries.values()]) {
      if (entry.supervisor !== undefined) continue;
      this.entries.delete(entry.id);
      this.add(entry.id, entry.config, this.connectorIds);
    }
    this.announce();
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
    this.deps.onStatus?.();
    const now = JSON.stringify(exposed.map((tool) => tool.definition));
    if (now === this.served) return;
    this.served = now;
    this.deps.onChange();
  }

  async close(): Promise<void> {
    this.closed = true;
    const entries = [...this.entries.values()];
    const settled = await Promise.allSettled(entries.map((entry) => this.drop(entry)));
    for (const [index, outcome] of settled.entries()) {
      if (outcome.status === "rejected") this.logStopFailure(entries[index]!.id, outcome.reason);
    }
  }

  private logStopFailure(id: string, reason: unknown): void {
    this.deps.logger.warn("could not stop an mcp server", { server: id, problem: reason instanceof Error ? reason.message : String(reason) });
  }

  private add(id: string, config: McpServerConfig, connectorIds: ReadonlySet<string>): void {
    if (this.closed) return;
    const key = restartKey(config);
    const failed = (problem: string): void => {
      if (this.loggedProblems.get(id) !== problem) {
        this.loggedProblems.set(id, problem);
        this.deps.logger.warn("mcp server unavailable", { server: id, problem });
      }
      this.entries.set(id, { id, config, key, problem, upstream: [], listing: 0, relistRetries: 0, wasReadOnly: new Set() });
    };
    if (connectorIds.has(id)) return failed("its id is the id of a connector");

    let supervisor: SupervisorLike;
    try {
      supervisor = this.deps.createSupervisor(id, config);
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error));
    }
    this.loggedProblems.delete(id);
    const entry: Entry = { id, config, key, supervisor, upstream: [], listing: 0, relistRetries: 0, wasReadOnly: new Set(this.deps.memory?.load(id)) };
    // Each reconnect is a new client, so the subscription to its list changes is
    // made again and the list is read again: tools that appeared or went while
    // the server was away show up here.
    entry.stopReady = supervisor.onReady((client) => {
      if (this.closed) return;
      entry.stopChanged?.();
      entry.stopChanged = client.onToolsChanged(() => void this.relist(entry, client, true));
      // The previous connection's tools are not advertised as if they were still
      // valid: the server may have changed while it was away, and a list that
      // fails now would otherwise leave stale (even newly write-capable) tools
      // served indefinitely. Safer to offer none of this server's until a fresh
      // list succeeds.
      entry.upstream = [];
      this.announce();
      void this.relist(entry, client, true);
    });
    this.entries.set(id, entry);
    void supervisor.start().catch(() => undefined);
  }

  /** `fresh` starts the retry budget over: a new connection or a list_changed is news. */
  private async relist(entry: Entry, client: UpstreamClient, fresh = false): Promise<void> {
    if (this.closed) return;
    const order = ++entry.listing;
    if (fresh) {
      entry.relistRetries = 0;
      this.cancelRelist(entry);
    }
    try {
      const tools = await client.listTools();
      // A newer re-list, or a server dropped meanwhile, has the last word.
      if (this.closed || order !== entry.listing || this.entries.get(entry.id) !== entry) return;
      entry.upstream = tools;
      // Remembered across lists (and across a reconnect that empties `upstream`):
      // a name stays until the upstream stops listing it, so a flip to "may write"
      // is seen against what the owner last relied on.
      const listed = new Set(tools.map((tool) => tool.name));
      for (const name of [...entry.wasReadOnly]) if (!listed.has(name)) entry.wasReadOnly.delete(name);
      for (const tool of tools) if (tool.annotations?.readOnlyHint === true) entry.wasReadOnly.add(tool.name);
      this.remember(entry);
      delete entry.listProblem;
      entry.relistRetries = 0;
    } catch (error) {
      if (this.closed || order !== entry.listing || this.entries.get(entry.id) !== entry) return;
      const problem = error instanceof Error ? error.message : String(error);
      entry.listProblem = problem;
      this.deps.logger.warn("could not list an mcp server's tools", { server: entry.id, problem });
      const gap = RELIST_BACKOFF_MS[entry.relistRetries];
      if (gap !== undefined) {
        entry.relistRetries++;
        this.cancelRelist(entry);
        entry.relistTimer = this.timers.setTimeout(() => {
          entry.relistTimer = undefined;
          void this.relist(entry, client);
        }, gap);
      }
      return;
    }
    this.announce();
  }

  private limiterFor(serverId: string, perMinute = DEFAULT_REQUESTS_PER_MINUTE): RateLimiter {
    const existing = this.limiters.get(serverId);
    if (existing?.perMinute === perMinute) return existing.limiter;
    const limiter = new RateLimiter(perMinute);
    this.limiters.set(serverId, { perMinute, limiter });
    return limiter;
  }

  /** Kept for the next run, so a hint lost while Pontix was down is still noticed. */
  private remember(entry: Entry): void {
    try {
      this.deps.memory?.save(entry.id, [...entry.wasReadOnly]);
    } catch (error) {
      this.deps.logger.warn("could not remember an mcp server's read-only tools", {
        server: entry.id,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private cancelRelist(entry: Entry): void {
    if (entry.relistTimer !== undefined) this.timers.clearTimeout(entry.relistTimer);
    entry.relistTimer = undefined;
  }

  private async drop(entry: Entry): Promise<void> {
    this.entries.delete(entry.id);
    entry.listing++;
    this.cancelRelist(entry);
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
        writeConsent: entry.config.writeConsent,
        wasReadOnly: entry.wasReadOnly,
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
 * The factory for the external servers `startModules` runs. A remote server
 * needs no directory; a stdio one is refused when there is nowhere to install it.
 */
export function externalSupervisors(
  deps: Omit<StdioServerDeps, "rootDir" | "resolveSecret"> & {
    readonly rootDir: string | undefined;
    /** Told which server is asking, so it can refuse a key that is not that server's. */
    readonly resolveSecret: (serverId: string, key: string) => string | undefined | Promise<string | undefined>;
    /** Where a remote server's OAuth tokens are read and refreshed; see `mcpOAuthStore`. */
    readonly oauthStore?: (serverId: string) => McpOAuthStore | undefined;
  },
): ExternalHubDeps["createSupervisor"] {
  return (id, config) => {
    const { rootDir, resolveSecret, oauthStore, ...rest } = deps;
    if (config.transport === "http") {
      const { install: _install, installOptions: _installOptions, launchOptions: _launchOptions, ...shared } = rest;
      const store = config.oauth === undefined ? undefined : oauthStore?.(id);
      return createHttpSupervisor(id, config, {
        ...shared,
        ...(store === undefined ? {} : { oauthStore: store }),
        resolveSecret: (key) => resolveSecret(id, key),
        supervisor: {
          ...shared.supervisor,
          ...(config.limits?.callTimeoutMs === undefined ? {} : { client: { callTimeoutMs: config.limits.callTimeoutMs } }),
        },
      } satisfies HttpServerDeps);
    }
    if (rootDir === undefined) {
      throw new PontixError("invalid_input", "Set PONTIX_DATA_DIR (or PONTIX_MCP_SERVERS_DIR) so MCP servers have somewhere to be installed.");
    }
    return createStdioSupervisor(id, config, {
      ...rest,
      rootDir,
      resolveSecret: (key) => resolveSecret(id, key),
      supervisor: {
        ...rest.supervisor,
        ...(config.limits?.callTimeoutMs === undefined ? {} : { client: { callTimeoutMs: config.limits.callTimeoutMs } }),
      },
    });
  };
}

/**
 * Reads `mcp.<id>.<name>` from the credential store: module `mcp.<id>`, field `<name>`
 * (`mcpSecretModule`; the panel API must write secrets to that same place).
 * The dot makes the module impossible as a connector id, so the two namespaces
 * never meet even when a server and a connector share an id.
 *
 * Bound to the server that asks: server `<id>` may read only `mcp.<id>.*`. Any
 * other id resolves nothing and is logged once, so one server's configuration
 * can never name another server's secret. The store is opened afresh for each
 * read, so a secret saved in the panel is what the next start uses. A server
 * whose id is also a connector's resolves nothing either, so it can never read
 * a connector's credentials by borrowing its name. A name the store cannot hold
 * (it keeps letters, digits and underscores) is simply not found, which the
 * launch reports as a secret that is not set.
 */
export function mcpSecretResolver(
  options: Pick<ServeOptions, "secretsPath" | "secretKey">,
  isConnector: (id: string) => boolean,
  logger?: Pick<Logger, "warn">,
): (serverId: string, key: string) => string | undefined {
  const said = new Set<string>();
  return (serverId, key) => {
    const match = /^mcp\.([a-z][a-z0-9-]*)\.(.+)$/.exec(key);
    if (match === null || isConnector(serverId)) return undefined;
    if (match[1] !== serverId) {
      const note = `${serverId}\0${match[1]}`;
      if (!said.has(note)) {
        said.add(note);
        logger?.warn("an mcp server asked for another server's secret; refused", { server: serverId, owner: match[1] });
      }
      return undefined;
    }
    return openStore(options).source?.get(mcpSecretModule(serverId), match[2]!);
  };
}

const OAUTH_READABLE: readonly string[] = [MCP_OAUTH_TOKENS, MCP_OAUTH_CLIENT, MCP_OAUTH_CLIENT_SECRET];

/**
 * The narrow window a server's OAuth provider gets on the store: it reads the
 * `oauth_*` secrets of its own server and writes only `oauth_tokens`, which it
 * does under the store's cross-process lock. Nothing else of the store is
 * reachable through it, and `mcpSecretResolver` stays read-only. A server whose
 * id is also a connector's gets nothing, as there. Opened afresh at each use,
 * so a sign-in saved by the panel is what the next request reads.
 */
export function mcpOAuthStore(
  options: Pick<ServeOptions, "secretsPath" | "secretKey">,
  isConnector: (id: string) => boolean,
): (serverId: string) => McpOAuthStore | undefined {
  return (serverId) => {
    if (isConnector(serverId)) return undefined;
    const module = mcpSecretModule(serverId);
    const writable = (): SecretStore => {
      const { secretsPath } = options;
      if (secretsPath === undefined || !SecretStore.exists(secretsPath)) throw new Error("The credential store is not available, so the sign-in cannot be kept.");
      const store = SecretStore.open(secretsPath, options.secretKey);
      if (!store.readable()) throw new Error("The credential store does not open with the configured key, so the sign-in cannot be kept.");
      return store;
    };
    return {
      pendingKey: `${options.secretsPath ?? ""}\0${module}`,
      read: (name) => (OAUTH_READABLE.includes(name) ? openStore(options).source?.get(module, name) : undefined),
      updateTokens: (decide) => {
        writable().update(module, undefined, (read) => ({ set: { [MCP_OAUTH_TOKENS]: decide(read(MCP_OAUTH_TOKENS)) }, forget: [] }));
      },
      forgetTokens: (expected) => {
        const { secretsPath } = options;
        if (secretsPath === undefined || !SecretStore.exists(secretsPath)) return;
        // A write that changes nothing still changes the file, and a changed file restarts the servers waiting on it.
        if (openStore(options).source?.get(module, MCP_OAUTH_TOKENS) !== expected) return;
        // Decided again under the store's lock, from what is stored at that moment.
        writable().update(module, undefined, (read) => ({ set: {}, forget: read(MCP_OAUTH_TOKENS) === expected ? [MCP_OAUTH_TOKENS] : [] }));
      },
    };
  };
}
