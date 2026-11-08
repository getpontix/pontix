import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RateLimiter, createLogger } from "@conduit/core";
import { ModuleRuntime } from "./runtime.js";
import type { Resolved } from "./credentials.js";
import { registrable, type ModuleStatus, type ServeOptions } from "./options.js";
import type { StatusReporter } from "./report.js";
import { describeError, qualifiedToolName, registerTools } from "./tools.js";

/**
 * Bringing up one module, and keeping its failure to itself.
 *
 * This is what makes one process acceptable: a module with a missing password
 * or a broken upstream is reported as unavailable and its tools stay
 * unregistered, while every other module serves normally.
 */
/**
 * A module that has been started, and can be registered on a server.
 *
 * Starting is expensive and happens once — it logs in, opens a session and runs
 * a healthcheck. Registering is cheap and happens per connected client, which
 * is what makes more than one client possible over HTTP: an `McpServer` binds
 * one transport, so each connection needs its own server built from the same
 * already-started modules.
 */
export interface StartedModule {
  readonly status: ModuleStatus;
  /** Absent when the module could not start. */
  readonly register?: (server: McpServer) => void;
  /**
   * The live session, when there is one.
   *
   * Held so credentials can be reloaded without a restart: the module stays
   * registered and its tools do not change, only the session behind them.
   */
  readonly runtime?: ModuleRuntime;
}

export async function start(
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
    // Resolved here rather than reused from `entry`, so the failure of a module
    // whose credentials were missing still reads the same. `entry.error` is
    // what that resolution threw at startup.
    if (entry.credentials === undefined) throw entry.error;

    // A limiter each, not one shared: politeness is owed per upstream, and one
    // busy module must not spend another module's budget. It outlives every
    // session the runtime opens, so a reload cannot reset the budget.
    const limiter = new RateLimiter(requestsPerMinute);
    const runtime = await ModuleRuntime.open(adapter, entry.env, entry.store, limiter, logger);
    closers.push(() => runtime.close());

    const register = (target: McpServer): void => {
      registerTools(adapter, runtime, target, logger, options, reporter);
    };

    // Which tools will be served, decided without a server to register on.
    // Same predicate `registerTools` applies — it is called, not copied, and a
    // test pins that the two agree.
    const tools = adapter.tools
      .map((tool) => ({ tool, qualifiedName: qualifiedToolName(adapter.id, tool.name) }))
      .filter(({ tool, qualifiedName }) =>
        registrable(tool, { moduleId: adapter.id, qualifiedName }, options),
      )
      .map(({ qualifiedName }) => qualifiedName);

    logger.info("module ready", { adapter: adapter.id, sourceKind: adapter.sourceKind, tools: tools.length });
    return { status: describe("ready", tools), register, runtime };
  } catch (error) {
    // Reported, not fatal. The message is the mapped one, so a wrong password
    // never reaches the client as an upstream payload.
    const problem = describeError(error);
    logger.warn("module unavailable", { adapter: adapter.id, problem });
    return { status: describe("unavailable", [], problem) };
  }
}
