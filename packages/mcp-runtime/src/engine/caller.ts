/**
 * Who asked for a call, for the record of it.
 *
 * `via` is the access path. `tokenId` names the API token a path authenticated
 * with, never the secret: it is what lets an operator see which token did what.
 */
export interface Caller {
  readonly via: "mcp" | "rest" | "cli";
  readonly tokenId?: string;
  /**
   * What this caller is limited to, on top of the operator's rules. Only ever
   * narrows. Applied by the engine once the account is known, so an access path
   * cannot forget it, and never recorded: it says what a token may do, which an
   * audit line has no business repeating. MCP passes none.
   */
  readonly restriction?: CallRestriction;
}

/**
 * A limit on one caller (an API token's scope), in the engine's own terms: no
 * token type, so the engine stays free of whoever decides the limit.
 */
export interface CallRestriction {
  /** Whether the caller may reach this tool at all. A tool it cannot reach does not exist for it. */
  sees(tool: { readonly moduleId: string; readonly toolName: string }): boolean;
  /** Whether the caller may use a tool that changes things. */
  readonly writes: boolean;
  /**
   * Present when the caller is limited to some accounts of the module: says
   * whether a slot is one of them (`""` is the primary). Absent means any.
   */
  accountFilter(moduleId: string): ((slot: string) => boolean) | undefined;
}

/** What goes into an activity event or an audit line, and nothing else about the caller. */
export interface RecordedCaller {
  readonly via?: Exclude<Caller["via"], "mcp">;
  readonly tokenId?: string;
}

/**
 * The caller as it is written down.
 *
 * Absent means MCP, the way an absent `source` means a connector: every record
 * written before callers existed came from MCP, so writing `via: "mcp"` would
 * change what an MCP call has always left behind and say nothing new. A token id
 * is kept whatever the path.
 */
export function recordedCaller(caller: Caller | undefined): RecordedCaller {
  if (caller === undefined) return {};
  return {
    ...(caller.via === "mcp" ? {} : { via: caller.via }),
    ...(caller.tokenId === undefined ? {} : { tokenId: caller.tokenId }),
  };
}

/**
 * Why a call failed in a way the operator's rules or a wrong name explain, as a
 * machine can read it. The codes stay as they are (`not_supported` for every
 * refusal) and cannot tell these apart, nor a refusal from a connector's own
 * `not_supported`; an absent reason means the failure is the tool's or its
 * upstream's own.
 */
export type FailureReason =
  /** The operator's rules block it, or could not be read. */
  | "blocked"
  /** Writes are not open for this tool on this account. */
  | "writes"
  /** The tool returns other people's data and the operator has not allowed it. */
  | "third_party_data"
  /** An external server's write tool the owner has to confirm again. */
  | "needs_consent"
  /** The account named is not one the module has. */
  | "unknown_account"
  /** The tool is not offered any more. */
  | "unknown_tool"
  /** The caller's own limits (an API token's scope) do not reach it. */
  | "token_scope";
