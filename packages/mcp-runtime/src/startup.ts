import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RateLimiter, TtlCache, createLogger, redact, type AdapterContext } from "@conduit/core";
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
