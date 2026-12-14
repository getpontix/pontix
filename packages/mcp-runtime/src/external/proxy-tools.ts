import { PontixError, toolFingerprint, type McpServerConfig } from "@pontix/core";
import { refusal, type ServeOptions } from "../options.js";
import { describeError, qualifiedToolName } from "../tools.js";
import type { UpstreamCallResult, UpstreamClient, UpstreamTool } from "./client.js";

/**
 * Which of an external server's tools Pontix puts in front of a client, under
 * what name, and how a call to one is forwarded (issue #176, Joining the
 * registry, Naming and collisions).
 *
 * Pure on purpose: everything here is a function of the upstream's tool list,
 * the owner's `tools` map and the serve options, so a re-list after
 * `tools/list_changed` is just another call with a new list. Nothing is kept
 * between calls, which is what makes "a tool that lost its read-only hint is
 * gone" true without any bookkeeping.
 */

/** What MCP clients accept in a tool name, and the longest name they accept. */
const TOOL_NAME = /^[A-Za-z0-9_-]+$/;
const MAX_TOOL_NAME_CHARS = 128;

/** One upstream tool as a Pontix client sees it. */
export interface ProxiedTool {
  readonly serverId: string;
  /** The upstream's own name: what a call is forwarded under. */
  readonly upstreamName: string;
  /** `<serverId>_<tool>`, what the client sees. */
  readonly name: string;
  /** The upstream's definition as it gave it, with only `name` replaced. */
  readonly definition: UpstreamTool;
  /** True unless the upstream says `readOnlyHint: true`. Never upgraded on Pontix's own say-so. */
  readonly mayWrite: boolean;
}

/**
 * `needs_consent`: the owner wants this tool (or it was on as read-only) but it
 * may write and no valid confirmation covers the tool as it is now.
 */
export type SkipReason = "bad_name" | "collision" | "needs_consent";

export interface SkippedTool {
  readonly serverId: string;
  readonly upstreamName: string;
  readonly reason: SkipReason;
}

export interface Selection {
  readonly exposed: readonly ProxiedTool[];
  readonly skipped: readonly SkippedTool[];
}

/**
 * Whether the owner's recorded confirmation covers this tool exactly as it is
 * listed now. An entry with no fingerprint (written before they existed) never
 * does: nothing says what the owner read.
 */
export function isConsented(tool: UpstreamTool, writeConsent: McpServerConfig["writeConsent"]): boolean {
  const consent = writeConsent !== undefined && Object.hasOwn(writeConsent, tool.name) ? writeConsent[tool.name] : undefined;
  return consent?.fingerprint !== undefined && consent.fingerprint === toolFingerprint(tool);
}

/**
 * Whether the owner's map and the upstream's hints expose this tool.
 *
 * An explicit entry wins either way. Without one only an upstream that says
 * the tool is read-only gets it on: a tool with no annotations, or any other
 * kind, is off until somebody turns it on.
 */
export function isSelected(tool: UpstreamTool, tools: McpServerConfig["tools"]): boolean {
  const chosen = Object.hasOwn(tools, tool.name) ? tools[tool.name] : undefined;
  return chosen ?? tool.annotations?.readOnlyHint === true;
}

/**
 * The tools of one server that join the registry.
 *
 * `taken` holds the names already in use (connector tools, `pontix_status`,
 * earlier servers' tools). A tool that would reuse one is skipped, never
 * renamed: a silent rename would give a client a name the owner never saw.
 * The caller adds `exposed` names to `taken` before asking about the next server.
 */
export function selectProxyTools(args: {
  readonly serverId: string;
  readonly upstream: readonly UpstreamTool[];
  readonly tools: McpServerConfig["tools"];
  readonly writeConsent?: McpServerConfig["writeConsent"] | undefined;
  /** Tools this server listed read-only on an earlier list; one that now may write is reported, not silently dropped. */
  readonly wasReadOnly?: ReadonlySet<string> | undefined;
  readonly taken: ReadonlySet<string>;
  readonly options: Pick<ServeOptions, "allowWrites">;
}): Selection {
  const { serverId, upstream, tools, taken, options } = args;
  const exposed: ProxiedTool[] = [];
  const skipped: SkippedTool[] = [];
  const used = new Set(taken);
  const skip = (tool: UpstreamTool, reason: SkipReason): void => {
    skipped.push({ serverId, upstreamName: tool.name, reason });
  };

  for (const tool of upstream) {
    const mayWrite = tool.annotations?.readOnlyHint !== true;
    const name = qualifiedToolName(serverId, tool.name);
    if (!isSelected(tool, tools)) {
      // Off, and nobody turned it off: a tool that was read-only and is not any
      // more, which the owner has never confirmed as a write.
      const chosen = Object.hasOwn(tools, tool.name) ? tools[tool.name] : undefined;
      if (chosen === undefined && mayWrite && args.wasReadOnly?.has(tool.name) === true && TOOL_NAME.test(tool.name) && !taken.has(name)) {
        skip(tool, "needs_consent");
      }
      continue;
    }
    if (!TOOL_NAME.test(tool.name) || name.length > MAX_TOOL_NAME_CHARS) {
      skip(tool, "bad_name");
      continue;
    }
    if (used.has(name)) {
      skip(tool, "collision");
      continue;
    }
    // A write tool is exposed on the owner's confirmation of exactly this tool,
    // or on the global grant connector write tools answer to (the one rule, not
    // a copy of it). Selected by default only ever means read-only.
    if (mayWrite && !isConsented(tool, args.writeConsent)) {
      if (refusal({ readOnly: false }, { moduleId: serverId, qualifiedName: name, toolName: tool.name }, options)?.gate === "writes") {
        skip(tool, "needs_consent");
        continue;
      }
    }
    used.add(name);
    // `execution` is task support, which Pontix does not proxy: advertising it
    // would promise a client a call mode that is not there.
    const { execution: _execution, ...rest } = tool;
    exposed.push({ serverId, upstreamName: tool.name, name, definition: { ...rest, name }, mayWrite });
  }
  return { exposed, skipped };
}

/** What a failed call looks like to a client: the shape connector tools produce. */
export function errorResult(error: unknown): { isError: true; content: { type: "text"; text: string }[] } {
  return { isError: true, content: [{ type: "text", text: describeError(error) }] };
}

/**
 * Forwards one call under the upstream's own name.
 *
 * `client` is undefined while the server is not ready. That is answered here,
 * before anything is sent, with the same code the client wrapper uses for a
 * dropped connection.
 */
export async function forwardCall(
  tool: ProxiedTool,
  client: UpstreamClient | undefined,
  args: Record<string, unknown>,
): Promise<UpstreamCallResult> {
  if (client === undefined) {
    throw new PontixError("upstream_unavailable", `The MCP server "${tool.serverId}" is not ready; nothing was sent.`, {
      adapterId: tool.serverId,
    });
  }
  return client.callTool(tool.upstreamName, args, { mayWrite: tool.mayWrite });
}
