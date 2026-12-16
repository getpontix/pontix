import type { Adapter, AdapterSession } from "@pontix/core";
import type { Caller } from "./caller.js";
import { buildTools, type AccountsPort, type CallRecorder, type EngineTool, type ToolResult } from "./engine.js";
import { inputJsonSchema } from "./json-schema.js";
import type { PermissionOptions } from "./permissions.js";

/**
 * One tool served right now, as a caller that is not MCP sees it.
 *
 * The same shape for a connector's tool and for an external MCP server's, so a
 * REST route or a command line lists and calls both without knowing which is
 * which. It carries what to show (name, description, schema, what it can touch)
 * and one way to run it; the rules that decide whether it runs are the engine's
 * and, for an external server, the hub's, and are applied inside `invoke`.
 */
export interface CatalogueTool {
  /** What a client sees: `<moduleId>_<tool>`. Unique across the catalogue. */
  readonly name: string;
  readonly source: "connector" | "mcp-server";
  /** The connector's id, or the external server's. */
  readonly moduleId: string;
  /** The module's own name for the tool. */
  readonly toolName: string;
  readonly description: string;
  /** False for a tool an external server does not mark read-only. */
  readonly readOnly: boolean;
  readonly thirdPartyData?: readonly string[];
  /** The accounts a call can name, primary first. Absent when the tool does not route accounts. */
  readonly accounts?: readonly string[];
  /** What a caller has to send, as JSON Schema. For a connector it includes `account` when the tool routes one. */
  readonly inputJsonSchema: Record<string, unknown>;
  /**
   * Validates `raw` where the tool can be validated here, then runs it.
   *
   * Decided against the rules as they are at the call, not as they were when
   * this entry was built: an entry held across a change still refuses what was
   * withdrawn.
   */
  invoke(raw: unknown, caller?: Caller): Promise<ToolResult>;
}

/** A served engine tool as a catalogue entry. `accounts` is read now: this is built per request. */
export function connectorEntry(tool: EngineTool, accounts: AccountsPort): CatalogueTool {
  return {
    name: tool.name,
    source: "connector",
    moduleId: tool.moduleId,
    toolName: tool.toolName,
    description: tool.description,
    readOnly: tool.readOnly,
    ...(tool.thirdPartyData === undefined ? {} : { thirdPartyData: tool.thirdPartyData }),
    ...(tool.routesAccounts ? { accounts: [...accounts.names()] } : {}),
    inputJsonSchema: inputJsonSchema(tool.inputSchema),
    invoke: (raw, caller) => tool.invoke(raw, caller),
  };
}

/** The tools of one module that it serves under these permissions. */
export function connectorCatalogue(
  adapter: Adapter<AdapterSession>,
  accounts: AccountsPort,
  options: PermissionOptions,
  recorder?: CallRecorder,
): CatalogueTool[] {
  return buildTools(adapter, accounts, options, recorder).flatMap((entry) =>
    entry.kind === "served" ? [connectorEntry(entry.tool, accounts)] : [],
  );
}
