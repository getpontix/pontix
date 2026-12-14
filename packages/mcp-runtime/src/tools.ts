import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LEGACY_ACCOUNT, PontixError, type Adapter, type AdapterSession, type createLogger } from "@pontix/core";
import { z } from "zod";
import type { ModuleAccounts } from "./module-accounts.js";
import { describeError } from "./describe-error.js";
import { parseWriteGrant, refusal, writeGrantedFor, type ModuleStatus, type ServeOptions } from "./options.js";
import type { ExternalServerStatus } from "./external/hub.js";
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
   * the only way to pick up a new one would be to restart the MCP client. It is
   * also what lets an account added while the server runs answer without one.
   */
  accounts: ModuleAccounts,
  server: McpServer,
  logger: ReturnType<typeof createLogger>,
  options: ServeOptions,
  reporter: StatusReporter | undefined,
): RegisteredTool[] {
  // Handles, not names: a module switched off while the server runs has to take
  // its tools back from a server that is already connected, and the handle is
  // the only thing that can remove one.
  const registered: RegisteredTool[] = [];

  try {
    for (const tool of adapter.tools) {
      const name = qualifiedToolName(adapter.id, tool.name);
      const origin = { moduleId: adapter.id, qualifiedName: name, toolName: tool.name };

      const refused = refusal(tool, origin, options);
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
        logger.warn("skipping a tool that returns other people's data; allow it in the control panel, or with allowThirdPartyData", {
          tool: name,
          returns: refused.returns.join(", "),
        });
        continue;
      }

      const known = accounts.names();
      const routed = withAccount(tool.input, known, accounts.primary());
      if (routed === undefined) {
        logger.warn("tool input cannot carry an account argument; it always runs against the primary account", {
          tool: name,
        });
      }

      // `registerTool` (not the deprecated `tool`) is what accepts a full Zod
      // object schema as `inputSchema`. The older signature wants a raw shape and
      // throws "expected a Zod schema or ToolAnnotations" on a `z.object(...)`,
      // which took down the whole server at startup. Covered by server.test.ts.
      const handle = server.registerTool(
        name,
        {
          description:
            routed === undefined && known.length > 1
              ? `${tool.description} Always runs against the primary account.`
              : tool.description,
          inputSchema: routed ?? tool.input,
        },
        async (raw: unknown) => {
          // The adapter never sees `account`: it is routing, not input.
          let input = raw;
          let asked: string | undefined;
          if (routed !== undefined && typeof raw === "object" && raw !== null) {
            const { account: requested, ...rest } = raw as Record<string, unknown>;
            input = rest;
            asked = typeof requested === "string" ? requested : undefined;
          }
          const startedAt = Date.now();
          let account: string | undefined;
          const record = (outcome: "ok" | "error" | "cached", error?: unknown): void => {
            const described = error === undefined ? undefined : describeError(error);
            reporter?.record({
              at: startedAt,
              module: adapter.id,
              tool: name,
              // Absent means the primary account, so a single-account setup
              // writes exactly what it always did.
              ...(account === undefined ? {} : { account }),
              outcome,
              durationMs: Date.now() - startedAt,
              ...(error instanceof PontixError ? { code: error.code } : {}),
              // The mapped message, which for a drifted upstream names the keys
              // the service actually sent. That is the whole point of recording it.
              ...(described === undefined ? {} : { detail: described }),
            });
          };
          const fail = (error: unknown) => {
            record("error", error);
            return { isError: true, content: [{ type: "text" as const, text: describeError(error) }] };
          };

          let target: ReturnType<ModuleAccounts["resolve"]>;
          try {
            target = accounts.resolve(asked);
          } catch (error) {
            return fail(error);
          }
          if (!target.primary) account = target.name;

          // Registration let this tool in because some grant matches it; whether
          // this account is covered can only be asked now.
          if (!tool.readOnly && !writeGrantedFor(origin, target.primary ? "" : target.name, options.allowWrites, accounts.boundPrimary(), accounts.boundLegacyPrimary())) {
            return fail(
              new PontixError(
                "not_supported",
                `Writes are not enabled for account "${target.name}" of ${adapter.id}. ` +
                  `Grant it with --allow-writes=${adapter.id}:${target.name}, or ${adapter.id} for every account.`,
              ),
            );
          }

          const { runtime } = target;
          const lease = runtime.borrow();
          const run = async (): Promise<unknown> => tool.execute(lease.session, input, lease.context);
          // Per account: an answer fetched as one account is never served to another.
          const cache = tool.cacheTtlMs === undefined ? undefined : runtime.cacheFor(tool.name, tool.cacheTtlMs);
          const key = JSON.stringify(input);
          // Asked before the call so a served-from-cache answer is reported as
          // such: a panel showing "12 calls" is misleading if 11 never left.
          const wasCached = cache !== undefined && cache.get(key) !== undefined;

          try {
            const result = cache ? await cache.wrap(key, run) : await run();
            record(wasCached ? "cached" : "ok");
            return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
          } catch (error) {
            return fail(error);
          } finally {
            // Given back whatever happened: a session swapped out while this call
            // was running is closed only once the last call using it returns.
            lease.done();
          }
        },
      );
      registered.push(handle);
    }
  } catch (error) {
    // A tool that cannot be registered leaves no half of a module behind: what
    // was registered before it is taken back, so the caller never has to guess
    // which handles exist.
    for (const handle of registered) handle.remove();
    throw error;
  }

  return registered;
}

/**
 * The tool's input with an optional `account` added, or undefined when that is
 * not safe to do.
 *
 * Not safe when the input is not a plain object schema (nothing to extend) or
 * already has an `account` of its own, which belongs to the adapter and must
 * reach it untouched. Such a tool still works; it just always runs against the
 * primary account.
 */
function withAccount(
  input: z.ZodTypeAny,
  known: readonly string[],
  primary: string,
): z.ZodTypeAny | undefined {
  // Checked by shape rather than `instanceof`, so a schema built with another
  // copy of Zod 4 is still recognised. Zod 4 keeps a schema's kind in
  // `_zod.def.type`; Zod 3's `_def.typeName` no longer exists.
  //
  // A refined object is still of type "object" in Zod 4 (Zod 3 wrapped it in
  // ZodEffects), with the refinement in `checks`. Extending it would hand the
  // refinement a value carrying `account`, so it is left alone, as before.
  const object = input as Partial<z.ZodObject<z.ZodRawShape>> & {
    _zod?: { def?: { type?: string; checks?: readonly unknown[] } };
  };
  const def = object._zod?.def;
  if (def?.type !== "object" || typeof object.extend !== "function") return undefined;
  if (def.checks !== undefined && def.checks.length > 0) return undefined;
  if (object.shape !== undefined && "account" in object.shape) return undefined;

  return object.extend({
    account: z
      .string()
      .optional()
      .describe(
        `Which account to use. Omit it for the primary account (${primary}). Accounts: ${known.join(", ")}.` +
          // The old name of the primary account, so callers written against it still work.
          (known.includes(LEGACY_ACCOUNT) ? "" : ` "${LEGACY_ACCOUNT}" also means the primary account.`),
      ),
  });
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
  // `module:account` is understood: the account is only checked for being a
  // name, not for existing, because accounts can be added while the server runs.
  return allowWrites.filter((grant) => {
    const parsed = parseWriteGrant(grant);
    return parsed === undefined || !known.has(parsed.target);
  });
}

/**
 * Tells the model, and the operator reading the transcript, which modules came
 * up and why the others did not.
 *
 * Tolerant startup makes this necessary rather than nice: without it, a module
 * whose password is missing simply has no tools, and nothing anywhere says so.
 */
export function registerStatusTool(
  server: McpServer,
  /** A function when the answer can change while the server runs, as accounts do. */
  modules: readonly ModuleStatus[] | (() => readonly ModuleStatus[]),
  /** The external MCP servers, when this server runs any. Listed only when there is at least one. */
  externalServers?: () => readonly ExternalServerStatus[],
): void {
  server.registerTool(
    qualifiedToolName("pontix", "status"),
    {
      description:
        "List the connector modules this server loaded, as it is now: which are ready, and for any that are not, what to fix and which environment variables it reads. Also lists external MCP servers, with the tools of theirs the owner has to confirm again (needsConsent).",
      inputSchema: z.object({}),
    },
    async () => {
      const mcpServers = externalServers?.() ?? [];
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              { modules: typeof modules === "function" ? modules() : modules, ...(mcpServers.length === 0 ? {} : { mcpServers }) },
              null,
              2,
            ),
          },
        ],
      };
    },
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

export { describeError };
