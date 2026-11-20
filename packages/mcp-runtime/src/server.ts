import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PontixError, createLogger, type Adapter, type AdapterSession } from "@pontix/core";
import { openStore, resolve, scrubDeclaredCredentials, reportStoreProblem } from "./credentials.js";
import { readRequestsPerMinute, type ModuleStatus, type ServeOptions } from "./options.js";
import { watchCredentials } from "./reload.js";
import { StatusReporter } from "./report.js";
import { start } from "./startup.js";
import { registerStatusTool, unmatchedWriteGrants } from "./tools.js";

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
  /** Status as it is now; read it again for every use, accounts come and go. */
  readonly modules: () => readonly ModuleStatus[];
  readonly build: () => McpServer;
  readonly close: () => Promise<void>;
}

export async function startModules(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<StartedModules> {
  if (adapters.length === 0) {
    throw new PontixError("invalid_input", "No modules to serve. Install one, or name one to serve.");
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
    reportStoreProblem(store.problem, options.logLevel);
  }

  const resolved = adapters.map((adapter) => resolve(adapter, env, store.source));
  scrubDeclaredCredentials(adapters, env);

  // Said once, before any module starts: an operator who typed a name meant to
  // open something, and a warning is the lowest level that is still read.
  // A warning, not a refusal to start — the name may belong to a module the
  // panel has switched off, and that is not a reason to take the rest down.
  const unmatched = unmatchedWriteGrants(adapters, options);
  if (unmatched.length > 0) {
    createLogger(options.logLevel ?? "info", "pontix").warn(
      "allowWrites names no installed module and no known tool, so it opens nothing",
      { names: unmatched.join(", ") },
    );
  }

  const closers: Array<() => Promise<void>> = [];
  const reporter = options.statusFile === undefined ? undefined : new StatusReporter(options.statusFile);

  // Concurrently, deliberately: each module has its own limiter and its own
  // upstream, and sequentially two unreachable services would push startup past
  // the client's own initialize timeout before the transport was ever connected.
  const started = await Promise.all(
    resolved.map((entry) => start(entry, closers, requestsPerMinute, options, reporter)),
  );

  // Only the modules that came up: one that never started has no session to
  // replace and no registered tools to run against a new one.
  const accounts = new Map(
    started.flatMap((entry) => (entry.accounts === undefined ? [] : [[entry.status.id, entry.accounts] as const])),
  );
  const ready = started.filter((entry) => entry.register !== undefined);
  // Read again whenever asked: an account added while the server runs changes it.
  const currentModules = (): ModuleStatus[] => started.map((entry) => entry.status);
  reporter?.modules(currentModules());
  if (ready.length === 0) {
    // Nothing to serve is a startup failure, not a degraded server: an MCP
    // client would otherwise connect to a hub with no tools and no explanation.
    // Settled, not all: a closer that rejects here must not replace the reason
    // nothing started with an unrelated cleanup failure.
    await Promise.allSettled(closers.map((closeOne) => closeOne()));
    throw new PontixError(
      "auth_required",
      `No module could start. ${currentModules().map((m) => `${m.id}: ${m.problem ?? "unknown"}`).join("; ")}`,
    );
  }

  // A password changed in the panel reaches a server that is already running,
  // so editing one is not a reason to restart an MCP client. The module stays
  // registered and its tools do not change; only the session behind them does.
  const stopWatching = watchCredentials(accounts, options, createLogger(options.logLevel ?? "info", "pontix"), () =>
    reporter?.modules(currentModules()),
  );

  return {
    modules: currentModules,
    build: () => {
      const server = new McpServer({ name: "pontix", version: "0.0.0" });
      for (const entry of ready) entry.register?.(server);
      registerStatusTool(server, currentModules);
      return server;
    },
    close: async () => {
      stopWatching();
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
): Promise<{ server: McpServer; close: () => Promise<void>; modules: () => readonly ModuleStatus[] }> {
  const started = await startModules(adapters, options);
  return { server: started.build(), modules: started.modules, close: started.close };
}
