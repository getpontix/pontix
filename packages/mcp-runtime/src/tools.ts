import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ConduitError,
  TtlCache,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type createLogger,
} from "@conduit/core";
import { z } from "zod";
import { refusal, type ModuleStatus, type ServeOptions } from "./options.js";
import type { ModuleRuntime } from "./runtime.js";
import type { StatusReporter } from "./report.js";

/**
 * Registering what a module offers on a server, and naming it.
 *
 * Separate from starting a module because the two happen at different rates:
 * starting logs in and is done once, registering is done per connected client.
 */
export function registerTools(
  adapter: Adapter<AdapterSession>,
  /**
   * Asked for the session per call rather than handed one.
   *
   * That indirection is the whole of hot credential reloading: a handler that
   * captured a session would keep using the password it logged in with, and
   * the only way to pick up a new one would be to restart the MCP client.
   */
  runtime: ModuleRuntime,
  server: McpServer,
  logger: ReturnType<typeof createLogger>,
  options: ServeOptions,
  reporter: StatusReporter | undefined,
): string[] {
  const registered: string[] = [];
  // Owned by the module, not by this registration. Over HTTP a module's tools
  // are registered once per connected client, and a cache created here would
  // give every client its own — so two clients asking the same question would
  // both hit the upstream. The cache exists to be polite to a service, which
  // is a property of the module.
  const caches = runtime.caches();

  for (const tool of adapter.tools) {
    const name = qualifiedToolName(adapter.id, tool.name);

    const refused = refusal(tool, { moduleId: adapter.id, qualifiedName: name }, options);
    if (refused?.gate === "writes") {
      logger.warn(
        refused.granted === "nothing"
          ? "skipping write-capable tool; enable it explicitly with allowWrites"
          : "skipping write-capable tool; allowWrites names other modules or tools, not this one",
        { tool: name },
      );
      continue;
    }

    if (refused?.gate === "third_party_data") {
      // Named in the log, because "a tool is missing" is not a useful thing to
      // discover, and the kinds are what the operator has to weigh.
      logger.warn("skipping a tool that returns other people's data; enable it explicitly with allowThirdPartyData", {
        tool: name,
        returns: refused.returns.join(", "),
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
        const lease = runtime.borrow();
        const run = async (): Promise<unknown> =>
          tool.execute(lease.session, input, lease.context);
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
        } finally {
          // Given back whatever happened: a session swapped out while this call
          // was running is closed only once the last call using it returns.
          lease.done();
        }
      },
    );
    registered.push(name);
  }

  return registered;
}

/**
 * The names in `allowWrites` that match no installed module and no known tool.
 *
 * A typo here grants nothing and, without this, says nothing — the wrong answer
 * for someone who was trying to grant something. Matched against everything
 * the server was given, not against what it ended up serving, so a name that
 * is right but whose module could not start is not mistaken for a typo.
 */
export function unmatchedWriteGrants(
  adapters: readonly Adapter<AdapterSession>[],
  options: Pick<ServeOptions, "allowWrites">,
): string[] {
  const { allowWrites } = options;
  if (typeof allowWrites !== "object") return [];

  const known = new Set<string>();
  for (const adapter of adapters) {
    known.add(adapter.id);
    for (const tool of adapter.tools) known.add(qualifiedToolName(adapter.id, tool.name));
  }
  return allowWrites.filter((name) => !known.has(name));
}

/**
 * Tells the model, and the operator reading the transcript, which modules came
 * up and why the others did not.
 *
 * Tolerant startup makes this necessary rather than nice: without it, a module
 * whose password is missing simply has no tools, and nothing anywhere says so.
 */
export function registerStatusTool(server: McpServer, modules: readonly ModuleStatus[]): void {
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
export function describeError(error: unknown): string {
  if (error instanceof ConduitError) {
    return `[${error.code}] ${error.message}`;
  }
  return "[internal_error] The adapter failed unexpectedly. Check the server logs.";
}
