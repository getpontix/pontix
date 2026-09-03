import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ConduitError,
  TtlCache,
  createLogger,
  redact,
  resolveCredentials,
  RateLimiter,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type LogLevel,
} from "@conduit/core";

export interface ServeOptions {
  readonly requestsPerMinute?: number | undefined;
  readonly logLevel?: LogLevel | undefined;
  /**
   * Write-capable tools stay unregistered unless this is true. Read-only is
   * the default because a wrong write against someone's real account is not
   * an experiment you can undo.
   */
  readonly allowWrites?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/**
 * Turns an adapter declaration into a running MCP server over stdio.
 *
 * Adapter authors never touch this file: whatever they declare in `tools`
 * shows up as `<adapterId>.<toolName>` with schema validation, caching,
 * rate limiting and error mapping already applied.
 */
export async function serveAdapter<TSession extends AdapterSession>(
  adapter: Adapter<TSession>,
  options: ServeOptions = {},
): Promise<void> {
  const { server, close } = await buildServer(adapter, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async (): Promise<void> => {
    await close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

export async function buildServer<TSession extends AdapterSession>(
  adapter: Adapter<TSession>,
  options: ServeOptions = {},
): Promise<{ server: McpServer; close: () => Promise<void> }> {
  const env = options.env ?? process.env;
  const logger = createLogger(options.logLevel ?? "info", adapter.id);
  const limiter = new RateLimiter(options.requestsPerMinute ?? readRequestsPerMinute(env));
  const credentials = resolveCredentials(adapter.credentials, env, adapter.id);
  // Answers "did my .env actually load?" without printing a secret to do it.
  // This is the call site `redact` was written for.
  logger.debug("credentials resolved", redact(adapter.credentials, credentials));

  const context: AdapterContext = { credentials, logger, limiter };
  const session = await adapter.createSession(context);
  await session.healthcheck();

  const server = new McpServer({ name: `conduit-${adapter.id}`, version: "0.0.0" });
  const caches = new Map<string, TtlCache<unknown>>();

  for (const tool of adapter.tools) {
    if (!tool.readOnly && options.allowWrites !== true) {
      logger.warn("skipping write-capable tool; enable it explicitly with allowWrites", {
        tool: qualifiedToolName(adapter.id, tool.name),
      });
      continue;
    }

    if (tool.cacheTtlMs !== undefined) {
      caches.set(tool.name, new TtlCache<unknown>(tool.cacheTtlMs));
    }

    // `registerTool` (not the deprecated `tool`) is what accepts a full Zod
    // object schema as `inputSchema`. The older signature wants a raw shape and
    // throws "expected a Zod schema or ToolAnnotations" on a `z.object(...)`,
    // which took down the whole server at startup. Covered by server.test.ts.
    server.registerTool(
      qualifiedToolName(adapter.id, tool.name),
      { description: tool.description, inputSchema: tool.input },
      async (input: unknown) => {
        const run = async (): Promise<unknown> => tool.execute(session, input, context);
        const cache = caches.get(tool.name);
        try {
          const result = cache ? await cache.wrap(JSON.stringify(input), run) : await run();
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text" as const, text: describeError(error) }] };
        }
      },
    );
  }

  logger.info("adapter ready", {
    adapter: adapter.id,
    sourceKind: adapter.sourceKind,
    tools: adapter.tools.length,
  });

  return { server, close: () => session.close() };
}

const DEFAULT_REQUESTS_PER_MINUTE = 20;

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

/** The name a client sees. Adapter id prefix is what keeps two connectors from colliding. */
export function qualifiedToolName(adapterId: string, toolName: string): string {
  return `${adapterId}.${toolName}`;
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
