import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger, type Adapter, type AdapterSession, type RateLimiter } from "@pontix/core";
import type { BrowserPool } from "./browser.js";
import { ModuleAccounts, primaryNameFor } from "./module-accounts.js";
import { createSessionLocks } from "./session-lock.js";
import { storeWriter, type Resolved } from "./credentials.js";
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
  /** Read fresh each time: accounts can be added or removed while the server runs. */
  readonly status: ModuleStatus;
  /**
   * Absent when the module could not start. Returns the handles of the tools it
   * registered, which is how they are taken back when the module is switched off.
   */
  readonly register?: (server: McpServer) => RegisteredTool[];
  /**
   * The module's accounts, when any is serving.
   *
   * Held so credentials can be reloaded without a restart, and so an account
   * added later starts answering: the module stays registered and its tools do
   * not change, only the sessions behind them.
   */
  readonly accounts?: ModuleAccounts;
}

/**
 * Which tools of this module are served under these options, decided without a
 * server to register on. The same predicate `registerTools` applies: it is
 * called, not copied, and a test pins that the two agree.
 */
export function servedToolNames(adapter: Adapter<AdapterSession>, options: ServeOptions): string[] {
  return adapter.tools
    .map((tool) => ({ tool, qualifiedName: qualifiedToolName(adapter.id, tool.name) }))
    .filter(({ tool, qualifiedName }) => registrable(tool, { moduleId: adapter.id, qualifiedName, toolName: tool.name }, options))
    .map(({ qualifiedName }) => qualifiedName);
}

export async function start(
  entry: Resolved,
  /**
   * The module's limiter, handed in rather than made here: a module switched off
   * and on again is started again, and a limiter made per start would give it a
   * fresh budget every time somebody flipped the switch.
   */
  limiter: RateLimiter,
  options: ServeOptions,
  reporter: StatusReporter | undefined,
  /** Called when an account's state changed with nobody asking, e.g. a lock was won. */
  changed?: () => void,
  /** The server's one browser, shared by every module with `browserOrigins`; absent, each runtime keeps its own. */
  browsers?: BrowserPool,
): Promise<StartedModule> {
  const { adapter } = entry;
  const logger = createLogger(options.logLevel ?? "info", adapter.id);
  const declared = adapter.credentials.fields.map((field) => field.env);

  // One limiter for the module, shared by all its accounts: politeness is owed
  // per upstream, and one busy module must not spend another module's budget.
  // It outlives every session a runtime opens, so a reload cannot reset it, and
  // it outlives the start itself, so neither can a switch.
  const locks =
    options.sessionLocks ?? (options.locksDir === undefined ? undefined : createSessionLocks({ dir: options.locksDir }));
  const accounts = new ModuleAccounts(adapter, entry.env, limiter, logger, {
    writer: storeWriter(options),
    ...(options.files === undefined ? {} : { files: options.files }),
    ...(locks === undefined ? {} : { locks }),
    ...(options.lockPollMs === undefined ? {} : { lockPollMs: options.lockPollMs }),
    ...(options.drainMs === undefined ? {} : { drainMs: options.drainMs }),
    ...(changed === undefined ? {} : { changed }),
    ...(browsers === undefined ? {} : { browsers }),
  });

  const describe = (state: ModuleStatus["state"], tools: string[], problem?: string): ModuleStatus => ({
    id: adapter.id,
    displayName: adapter.displayName,
    sourceKind: adapter.sourceKind,
    state,
    tools,
    credentials: declared,
    accounts: accounts.rows(),
    writeBinding: { primary: accounts.boundPrimary(), legacyDefault: accounts.boundLegacyPrimary() },
    ...(accounts.conflicts().length === 0 ? {} : { conflicts: accounts.conflicts() }),
    ...(problem === undefined ? {} : { problem }),
  });

  try {
    // Every account resolves and opens inside its own failure boundary, so a
    // module whose primary credentials are missing still reads the same: the
    // message is what resolution threw for that account.
    await accounts.sync(entry.store, primaryNameFor(adapter.id, options, accounts.named(entry.store)), false);
    // An account waiting for another process's session lock is not a failure:
    // the module is registered so its tools work once the lock frees.
    if (!accounts.serving() && !accounts.waiting()) {
      const problem = accounts.problem() ?? "unknown";
      logger.warn("module unavailable", { adapter: adapter.id, problem });
      return { status: describe("unavailable", [], problem) };
    }
    const register = (target: McpServer): RegisteredTool[] =>
      registerTools(adapter, accounts, target, logger, options, reporter);

    logger.info("module ready", {
      adapter: adapter.id,
      sourceKind: adapter.sourceKind,
      tools: servedToolNames(adapter, options).length,
    });
    return {
      get status() {
        // Derived from what is serving now: the last account may have gone,
        // or the only one that worked may have been removed.
        // Asked each time: consent changes while the server runs, and the tools
        // reported must be the ones registered.
        return accounts.serving() ? describe("ready", servedToolNames(adapter, options)) : describe("unavailable", [], accounts.problem() ?? "no account is serving");
      },
      register,
      accounts,
    };
  } catch (error) {
    // Reported, not fatal. The message is the mapped one, so a wrong password
    // never reaches the client as an upstream payload.
    const problem = describeError(error);
    logger.warn("module unavailable", { adapter: adapter.id, problem });
    return { status: describe("unavailable", [], problem) };
  }
}
