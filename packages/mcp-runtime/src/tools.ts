import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { denyNamesTool, grantNamesTool, type Adapter, type AdapterSession, type PermissionPolicy, type createLogger } from "@pontix/core";
import { z } from "zod";
import type { ModuleAccounts } from "./module-accounts.js";
import { buildTools, describeError, parseWriteGrant, qualifiedToolName, type ToolResult } from "./engine/index.js";
import type { ModuleStatus, ServeOptions } from "./options.js";
import type { ExternalServerStatus } from "./external/hub.js";
import type { StatusReporter } from "./report.js";

/**
 * Registering what a module offers on an MCP server.
 *
 * Only the MCP half of serving a tool: what to offer, whether a call may run,
 * which account answers and what is recorded are the engine's, and this turns
 * what it gives into registrations and its results into MCP answers.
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
    for (const entry of buildTools(adapter, accounts, options, reporter)) {
      if (entry.kind === "skipped") {
        const { refusal: refused, name } = entry;
        if (refused.gate === "denied") {
          logger.warn(
            refused.reason === "rule"
              ? "not serving a tool the operator blocked in the control panel"
              : "not serving a tool: the permission rules for this connector could not be read, so it is blocked; fix panel.json",
            { tool: name },
          );
        } else if (refused.gate === "writes") {
          logger.warn(
            refused.granted === "nothing"
              ? "skipping write-capable tool; enable it explicitly with allowWrites"
              : "skipping write-capable tool; allowWrites names other modules or tools, not this one",
            { tool: name },
          );
        } else {
          // Named in the log, because "a tool is missing" is not a useful thing to
          // discover, and the kinds are what the operator has to weigh.
          logger.warn("skipping a tool that returns other people's data; allow it in the control panel, or with allowThirdPartyData", {
            tool: name,
            returns: refused.returns.join(", "),
          });
        }
        continue;
      }

      const { tool } = entry;
      if (!tool.routesAccounts) {
        logger.warn("tool input cannot carry an account argument; it always runs against the primary account", {
          tool: tool.name,
        });
      }

      // `registerTool` (not the deprecated `tool`) is what accepts a full Zod
      // object schema as `inputSchema`. The older signature wants a raw shape and
      // throws "expected a Zod schema or ToolAnnotations" on a `z.object(...)`,
      // which took down the whole server at startup. Covered by server.test.ts.
      //
      // The SDK parses the arguments with this schema before it calls the
      // handler, which is why the handler enters the engine after validation.
      const handle = server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: tool.inputSchema },
        async (parsed: unknown) => toCallToolResult(await tool.invokeParsed(parsed, { via: "mcp" })),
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

function toCallToolResult(result: ToolResult): CallToolResult {
  if (!result.ok) return { isError: true, content: [{ type: "text" as const, text: result.message }] };
  // `json` is undefined for a tool that returned nothing. That is passed on
  // as it always was: the client rejects such a result, and clients depend on
  // the shape rather than on a text made up here.
  return { content: [{ type: "text" as const, text: result.json as string }] };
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
 * The rules of the panel's `permissions` that name a tool their connector does
 * not have, as `connector.deny: tool` and `connector.allowWrites: tool`.
 *
 * Like `unmatchedWriteGrants` for the flag: a typo here blocks or grants nothing
 * and, without this, says nothing. Only connectors that are loaded are checked,
 * because a rule for one that is switched off or not installed yet may be right.
 * A deny matches the tool's own name and the prefixed one, a grant only its own
 * (core decides, as it does for the call).
 */
export function unmatchedRuleTools(adapters: readonly Adapter<AdapterSession>[], policy: PermissionPolicy | undefined): string[] {
  if (policy === undefined || policy.denyAll) return [];
  const unmatched: string[] = [];
  for (const adapter of adapters) {
    const connector = policy.connectors.get(adapter.id);
    if (connector === undefined || connector.unreadable) continue;
    const names = adapter.tools.map((tool) => ({ moduleId: adapter.id, qualifiedName: qualifiedToolName(adapter.id, tool.name), toolName: tool.name }));
    for (const rule of connector.deny) {
      if (rule.tool !== undefined && !names.some((tool) => denyNamesTool(rule.tool as string, tool))) unmatched.push(`${adapter.id}.deny: ${rule.tool}`);
    }
    for (const grant of connector.allowWrites) {
      if (!names.some((tool) => grantNamesTool(grant.tool, tool))) unmatched.push(`${adapter.id}.allowWrites: ${grant.tool}`);
    }
  }
  return unmatched;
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

export { describeError, qualifiedToolName };
