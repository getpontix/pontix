import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ConduitError,
  TtlCache,
  createLogger,
  redact,
  resolveCredentials,
  SecretStore,
  RateLimiter,
  type CredentialSource,
  type ResolvedCredentials,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type LogLevel,
} from "@conduit/core";
import { z } from "zod";
import { StatusReporter } from "./report.js";

export interface ServeOptions {
  readonly requestsPerMinute?: number | undefined;
  readonly logLevel?: LogLevel | undefined;
  /**
   * Write-capable tools stay unregistered unless this is true. Read-only is
   * the default because a wrong write against someone's real account is not
   * an experiment you can undo.
   */
  readonly allowWrites?: boolean | undefined;
  /**
   * Tools that can return other people's data stay unregistered unless this is
   * true.
   *
   * The same shape as `allowWrites` and for a related reason. A wrong write
   * cannot be undone; a third party's name, once handed to a model provider,
   * cannot be taken back either. The difference is whose decision it is: the
   * operator may be entirely entitled to see the three people they are playing
   * padel with, and is the only one who can weigh sending that somewhere else.
   *
   * Off by default, so the choice is made rather than defaulted into.
   */
  readonly allowThirdPartyData?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /**
   * Where to publish what the server is doing. Omit and nothing is written.
   *
   * A stdio server is a child process with no port, so a file is how anything
   * else — a panel, a log tail, you — finds out why a call failed.
   */
  readonly statusFile?: string | undefined;
  /**
   * The encrypted credential store, and the key that opens it.
   *
   * Consulted before the environment, so a value typed into the panel wins and
   * anything already set as a variable keeps working. Omit either and the
   * environment is the only source, exactly as before.
   */
  readonly secretsPath?: string | undefined;
  readonly secretKey?: string | undefined;
}

/**
 * Whether a tool may be registered at all, given what the operator allowed.
 *
 * One predicate, used both to register and to report, because a status that
 * disagreed with what is actually served would be worse than no status.
 */
function registrable(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  options: ServeOptions,
): boolean {
  if (!tool.readOnly && options.allowWrites !== true) return false;
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true) return false;
  return true;
}

/** What became of one module at startup. Reported by the `conduit_status` tool. */
export interface ModuleStatus {
  readonly id: string;
  readonly displayName: string;
  readonly sourceKind: string;
  readonly state: "ready" | "unavailable";
  readonly tools: readonly string[];
  /** Present when the module could not start. Never carries a credential. */
  readonly problem?: string;
  /** The environment variables this module reads, so a fix is actionable. */
  readonly credentials: readonly string[];
}

const DEFAULT_REQUESTS_PER_MINUTE = 20;
/** How long cleanup gets on a signal before the process exits regardless. */
const SHUTDOWN_GRACE_MS = 3_000;

/**
 * Serves any number of modules from one process over stdio.
 *
 * One MCP entry, every connector. Tools stay namespaced by module
 * (`mercadona_list_orders`), so adding a service is installing a module rather
 * than editing a client configuration.
 *
 * Startup is deliberately **tolerant**: each module resolves its own
 * credentials, opens its own session and runs its own healthcheck inside its
 * own failure boundary. A module with a missing password or a broken upstream
 * is reported as unavailable and its tools stay unregistered — the others
 * serve normally. That is what makes one process acceptable: without it, a
 * single misconfigured connector would take every other one down with it.
 */
export async function serveAdapters(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<void> {
  const { server, close } = await buildServer(adapters, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Exit is not gated on cleanup succeeding. A module that hangs or throws on
  // close must not leave the process ignoring SIGTERM with credentials resident
  // in memory, so cleanup gets a bounded grace period and then we go.
  const shutdown = async (): Promise<void> => {
    const grace = new Promise((done) => setTimeout(done, SHUTDOWN_GRACE_MS).unref());
    await Promise.race([close().catch(() => undefined), grace]);
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

/**
 * Modules started once, ready to be served to one client or to many.
 *
 * `build` is what makes more than one client possible: an `McpServer` binds a
 * single transport, so every HTTP connection needs its own server — but they
 * all share these sessions, these limiters and these caches. Logging in once
 * per client would be both slow and rude to the upstream.
 */
export interface StartedModules {
  readonly modules: readonly ModuleStatus[];
  readonly build: () => McpServer;
  readonly close: () => Promise<void>;
}

export async function startModules(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<StartedModules> {
  if (adapters.length === 0) {
    throw new ConduitError("invalid_input", "No modules to serve. Install one, or name one to serve.");
  }

  const env = options.env ?? process.env;
  // Read once, outside every module's failure boundary: a malformed rate limit
  // is server-wide misconfiguration, not one connector being unavailable.
  const requestsPerMinute = options.requestsPerMinute ?? readRequestsPerMinute(env);

  // Resolve every module's credentials before any adapter code runs, then take
  // them out of the environment. One process means one `process.env`, where
  // `resolveCredentials` is a convention an adapter could simply ignore; after
  // this, no module can read any credential from it — not another's, not its own.
  // Opened once, outside every module's failure boundary: a store that cannot
  // be read is server-wide misconfiguration, not one connector being
  // unavailable, and the diagnostic has to say so — otherwise every module
  // reports "missing credentials" and points at the wrong thing.
  const store = openStore(options);
  if (store.problem !== undefined) {
    // Said before any module starts, and that ordering is the point: a module
    // whose credentials were in the store reports "missing credentials", which
    // is true and useless. Whoever reads this log needs the cause first.
    createLogger(options.logLevel ?? "info", "conduit").warn("credential store unavailable", {
      problem: store.problem,
    });
  }

  const resolved = adapters.map((adapter) => resolve(adapter, env, store.source));
  scrubDeclaredCredentials(adapters, env);

  const closers: Array<() => Promise<void>> = [];
  const reporter = options.statusFile === undefined ? undefined : new StatusReporter(options.statusFile);

  // Concurrently, deliberately: each module has its own limiter and its own
  // upstream, and sequentially two unreachable services would push startup past
  // the client's own initialize timeout before the transport was ever connected.
  const started = await Promise.all(
    resolved.map((entry) => start(entry, closers, requestsPerMinute, options, reporter)),
  );

  const modules = started.map((entry) => entry.status);
  const ready = started.filter((entry) => entry.register !== undefined);
  reporter?.modules(modules);
  if (ready.length === 0) {
    // Nothing to serve is a startup failure, not a degraded server: an MCP
    // client would otherwise connect to a hub with no tools and no explanation.
    // Settled, not all: a closer that rejects here must not replace the reason
    // nothing started with an unrelated cleanup failure.
    await Promise.allSettled(closers.map((closeOne) => closeOne()));
    throw new ConduitError(
      "auth_required",
      `No module could start. ${modules.map((m) => `${m.id}: ${m.problem ?? "unknown"}`).join("; ")}`,
    );
  }

  return {
    modules,
    build: () => {
      const server = new McpServer({ name: "conduit", version: "0.0.0" });
      for (const entry of ready) entry.register?.(server);
      registerStatusTool(server, modules);
      return server;
    },
    close: async () => {
      // Settled, so one module that refuses to close cannot keep the others
      // from closing — nor keep the process from exiting.
      await Promise.allSettled(closers.map((closeOne) => closeOne()));
    },
  };
}

/**
 * Starts the modules and builds one server for one client. The stdio case.
 */
export async function buildServer(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<{ server: McpServer; close: () => Promise<void>; modules: readonly ModuleStatus[] }> {
  const started = await startModules(adapters, options);
  return { server: started.build(), modules: started.modules, close: started.close };
}

interface Resolved {
  readonly adapter: Adapter<AdapterSession>;
  readonly credentials?: ResolvedCredentials;
  readonly error?: unknown;
}

/** Resolves one module's declared fields, keeping its failure to itself. */
function resolve(
  adapter: Adapter<AdapterSession>,
  env: NodeJS.ProcessEnv,
  store: CredentialSource | undefined,
): Resolved {
  try {
    return {
      adapter,
      credentials: resolveCredentials(adapter.credentials, env, adapter.id, store),
    };
  } catch (error) {
    return { adapter, error };
  }
}

/**
 * Opens the credential store, or explains once why it could not.
 *
 * Never throws. A store that will not open must leave the environment working
 * as the only source rather than stopping a server that may not need the store
 * at all — but it says so plainly, because "missing credentials" on every
 * module would send somebody to check passwords that are perfectly fine.
 */
function openStore(options: ServeOptions): { source?: CredentialSource; problem?: string } {
  if (options.secretsPath === undefined) return {};
  if (!SecretStore.exists(options.secretsPath)) return {};

  try {
    const store = SecretStore.open(options.secretsPath, options.secretKey);
    if (!store.readable()) {
      return {
        problem:
          `The credential store at ${options.secretsPath} exists but CONDUIT_SECRET_KEY does not open it. ` +
          "Stored credentials are unavailable; the environment is being used instead.",
      };
    }
    return { source: store };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

/** Removes every declared credential variable, so only the resolved copies remain. */
function scrubDeclaredCredentials(
  adapters: readonly Adapter<AdapterSession>[],
  env: NodeJS.ProcessEnv,
): void {
  for (const adapter of adapters) {
    for (const field of adapter.credentials.fields) delete env[field.env];
  }
}

/**
 * A module that has been started, and can be registered on a server.
 *
 * Starting is expensive and happens once — it logs in, opens a session and runs
 * a healthcheck. Registering is cheap and happens per connected client, which
 * is what makes more than one client possible over HTTP: an `McpServer` binds
 * one transport, so each connection needs its own server built from the same
 * already-started modules.
 */
interface StartedModule {
  readonly status: ModuleStatus;
  /** Absent when the module could not start. */
  readonly register?: (server: McpServer) => void;
}

async function start(
  entry: Resolved,
  closers: Array<() => Promise<void>>,
  requestsPerMinute: number,
  options: ServeOptions,
  reporter: StatusReporter | undefined,
): Promise<StartedModule> {
  const { adapter } = entry;
  const logger = createLogger(options.logLevel ?? "info", adapter.id);
  const declared = adapter.credentials.fields.map((field) => field.env);
  const describe = (state: ModuleStatus["state"], tools: string[], problem?: string): ModuleStatus => ({
    id: adapter.id,
    displayName: adapter.displayName,
    sourceKind: adapter.sourceKind,
    state,
    tools,
    credentials: declared,
    ...(problem === undefined ? {} : { problem }),
  });

  try {
    if (entry.credentials === undefined) throw entry.error;

    // A limiter each, not one shared: politeness is owed per upstream, and one
    // busy module must not spend another module's budget.
    const limiter = new RateLimiter(requestsPerMinute);
    const credentials = entry.credentials;
    // Which fields resolved, at --log-level debug, without printing a secret to
    // say so. This is the call site `redact` was written for.
    logger.debug("credentials resolved", redact(adapter.credentials, credentials));

    const context: AdapterContext = { credentials, logger, limiter };
    const session = await adapter.createSession(context);
    closers.push(() => session.close());
    await session.healthcheck();

    // Owned here so every client shares one cache per module.
    const caches = new Map<string, TtlCache<unknown>>();
    const register = (target: McpServer): void => {
      registerTools(adapter, session, context, target, logger, options, reporter, caches);
    };

    // Which tools will be served, decided without a server to register on.
    // Same predicate `registerTools` applies, and the one place it is written
    // twice — a test pins that the two agree.
    const tools = adapter.tools
      .filter((tool) => registrable(tool, options))
      .map((tool) => qualifiedToolName(adapter.id, tool.name));

    logger.info("module ready", { adapter: adapter.id, sourceKind: adapter.sourceKind, tools: tools.length });
    return { status: describe("ready", tools), register };
  } catch (error) {
    // Reported, not fatal. The message is the mapped one, so a wrong password
    // never reaches the client as an upstream payload.
    const problem = describeError(error);
    logger.warn("module unavailable", { adapter: adapter.id, problem });
    return { status: describe("unavailable", [], problem) };
  }
}

function registerTools(
  adapter: Adapter<AdapterSession>,
  session: AdapterSession,
  context: AdapterContext,
  server: McpServer,
  logger: ReturnType<typeof createLogger>,
  options: ServeOptions,
  reporter: StatusReporter | undefined,
  /**
   * Owned by the module, not by this registration.
   *
   * Over HTTP a module's tools are registered once per connected client, and a
   * cache created here would give every client its own — so two clients asking
   * the same question would both hit the upstream. The cache exists to be
   * polite to a service, which is a property of the module.
   */
  caches: Map<string, TtlCache<unknown>>,
): string[] {
  const registered: string[] = [];

  for (const tool of adapter.tools) {
    const name = qualifiedToolName(adapter.id, tool.name);

    if (!tool.readOnly && options.allowWrites !== true) {
      logger.warn("skipping write-capable tool; enable it explicitly with allowWrites", { tool: name });
      continue;
    }

    if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true) {
      // Named in the log, because "a tool is missing" is not a useful thing to
      // discover, and the kinds are what the operator has to weigh.
      logger.warn("skipping a tool that returns other people's data; enable it explicitly with allowThirdPartyData", {
        tool: name,
        returns: tool.thirdPartyData.join(", "),
      });
      continue;
    }

    // Never replaced: registering a second client must not discard what the
    // first one already warmed.
    if (tool.cacheTtlMs !== undefined && !caches.has(tool.name)) {
      caches.set(tool.name, new TtlCache<unknown>(tool.cacheTtlMs));
    }

    // `registerTool` (not the deprecated `tool`) is what accepts a full Zod
    // object schema as `inputSchema`. The older signature wants a raw shape and
    // throws "expected a Zod schema or ToolAnnotations" on a `z.object(...)`,
    // which took down the whole server at startup. Covered by server.test.ts.
    server.registerTool(
      name,
      { description: tool.description, inputSchema: tool.input },
      async (input: unknown) => {
        const run = async (): Promise<unknown> => tool.execute(session, input, context);
        const cache = caches.get(tool.name);
        const key = JSON.stringify(input);
        // Asked before the call so a served-from-cache answer is reported as
        // such: a panel showing "12 calls" is misleading if 11 never left.
        const wasCached = cache !== undefined && cache.get(key) !== undefined;
        const startedAt = Date.now();

        try {
          const result = cache ? await cache.wrap(key, run) : await run();
          reporter?.record({
            at: startedAt,
            module: adapter.id,
            tool: name,
            outcome: wasCached ? "cached" : "ok",
            durationMs: Date.now() - startedAt,
          });
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          const described = describeError(error);
          reporter?.record({
            at: startedAt,
            module: adapter.id,
            tool: name,
            outcome: "error",
            durationMs: Date.now() - startedAt,
            ...(error instanceof ConduitError ? { code: error.code } : {}),
            // The mapped message, which for a drifted upstream names the keys
            // the service actually sent. That is the whole point of recording it.
            detail: described,
          });
          return { isError: true, content: [{ type: "text" as const, text: described }] };
        }
      },
    );
    registered.push(name);
  }

  return registered;
}

/**
 * Tells the model, and the operator reading the transcript, which modules came
 * up and why the others did not.
 *
 * Tolerant startup makes this necessary rather than nice: without it, a module
 * whose password is missing simply has no tools, and nothing anywhere says so.
 */
function registerStatusTool(server: McpServer, modules: readonly ModuleStatus[]): void {
  server.registerTool(
    qualifiedToolName("conduit", "status"),
    {
      description:
        "List the connector modules this server loaded, as measured at startup: which were ready, and for any that were not, what to fix and which environment variables it reads.",
      inputSchema: z.object({}),
    },
    async () => ({
      content: [{ type: "text" as const, text: JSON.stringify({ modules }, null, 2) }],
    }),
  );
}

/**
 * `??` treats only null and undefined as nullish, so `Number("abc")` would sail
 * straight through it into the rate limiter as NaN. A typo in a flag or an env
 * var has to fail here, loudly, with the offending value quoted.
 */
function readRequestsPerMinute(env: NodeJS.ProcessEnv): number {
  const raw = env["CONDUIT_RATE_LIMIT_RPM"];
  if (raw === undefined || raw === "") return DEFAULT_REQUESTS_PER_MINUTE;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConduitError(
      "invalid_input",
      `CONDUIT_RATE_LIMIT_RPM must be a positive number, got "${raw}"`,
    );
  }
  return value;
}

/**
 * The name a client sees. The module prefix keeps two connectors from colliding.
 *
 * Underscore, not a dot: every MCP tool name observed in the wild uses only
 * letters, digits, underscores and dashes, and hosts that re-prefix aggregated
 * tools sanitise anything else. A dot buys nothing and risks being rewritten
 * somewhere downstream, so the separator stays inside the attested charset.
 */
export function qualifiedToolName(adapterId: string, toolName: string): string {
  return `${adapterId}_${toolName}`;
}

/**
 * Errors are surfaced to the model as text, so they must be actionable and
 * must never leak credentials or raw upstream payloads.
 */
function describeError(error: unknown): string {
  if (error instanceof ConduitError) {
    return `[${error.code}] ${error.message}`;
  }
  return "[internal_error] The adapter failed unexpectedly. Check the server logs.";
}
