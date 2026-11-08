import { ConduitError, type LogLevel } from "@conduit/core";

/**
 * What the operator asked the server to do, and what follows from it.
 *
 * Its own module because these are the contract: the CLI writes them, the HTTP
 * transport passes them through, and `registrable` is what they *mean* — so the
 * options and the predicate that reads them belong together rather than beside
 * the code that happens to call it.
 */
export interface ServeOptions {
  readonly requestsPerMinute?: number | undefined;
  readonly logLevel?: LogLevel | undefined;
  /**
   * Write-capable tools stay unregistered unless this opens them. Read-only is
   * the default because a wrong write against someone's real account is not
   * an experiment you can undo.
   *
   * `true` opens every write tool in every module — what the bare
   * `--allow-writes` has always meant, and it still does. A list opens only
   * what it names, where a name is a module id (`gcal`) or a qualified tool
   * name (`mercadona_add_to_cart`), freely mixed.
   *
   * Both forms because a module is too coarse a unit for the one that matters:
   * putting something in a basket and paying for it are the same module and
   * very different decisions. The two namespaces cannot collide — a module id
   * never contains an underscore and a qualified name always does.
   */
  readonly allowWrites?: boolean | readonly string[] | undefined;
  /**
   * Tools that can return other people's data stay unregistered unless this is
   * true.
   *
   * The same shape as `allowWrites` and for a related reason. A wrong write
   * cannot be undone; a third party's name, once handed to a model provider,
   * cannot be taken back either. The difference is whose decision it is: the
   * operator may be entirely entitled to see the three people they are playing
   * padel with, and is the only one who can weigh sending that somewhere else.
   *
   * Off by default, so the choice is made rather than defaulted into.
   */
  readonly allowThirdPartyData?: boolean | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /**
   * Where to publish what the server is doing. Omit and nothing is written.
   *
   * A stdio server is a child process with no port, so a file is how anything
   * else — a panel, a log tail, you — finds out why a call failed.
   */
  readonly statusFile?: string | undefined;
  /**
   * The encrypted credential store, and the key that opens it.
   *
   * Consulted before the environment, so a value typed into the panel wins and
   * anything already set as a variable keeps working. Omit either and the
   * environment is the only source, exactly as before.
   */
  readonly secretsPath?: string | undefined;
  readonly secretKey?: string | undefined;
}

/** Where a tool lives, which is what a write grant is matched against. */
export interface ToolOrigin {
  readonly moduleId: string;
  /** The name a client sees, `<moduleId>_<tool>`. */
  readonly qualifiedName: string;
}

/**
 * Why a tool is not served. Each case is something the operator can act on, and
 * the two write cases ask for different action: in one they never opened writes,
 * in the other they opened some and this tool is not among them.
 */
export type Refusal =
  | { readonly gate: "writes"; readonly granted: "nothing" | "other" }
  | { readonly gate: "third_party_data"; readonly returns: readonly string[] };

/**
 * The one place the rules for serving a tool are written.
 *
 * Registering a tool, reporting which tools are served and logging why one is
 * missing all ask this, and none of them may keep a copy of the rule: a status
 * that disagreed with what is actually served would be worse than no status,
 * and an inline copy of this check is how that happens.
 */
export function refusal(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: ServeOptions,
): Refusal | undefined {
  if (!tool.readOnly && !writeGranted(origin, options.allowWrites)) {
    const named = Array.isArray(options.allowWrites) && options.allowWrites.length > 0;
    return { gate: "writes", granted: named ? "other" : "nothing" };
  }
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true) {
    return { gate: "third_party_data", returns: tool.thirdPartyData };
  }
  return undefined;
}

/**
 * Whether a tool may be registered at all, given what the operator allowed.
 *
 * A reading of `refusal`: same answer, without the reason.
 */
export function registrable(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: ServeOptions,
): boolean {
  return refusal(tool, origin, options) === undefined;
}

function writeGranted(origin: ToolOrigin, allowWrites: ServeOptions["allowWrites"]): boolean {
  if (allowWrites === true) return true;
  if (allowWrites === undefined || allowWrites === false) return false;
  // Exact match on either name. A prefix would let `mercadona_add` open
  // whatever tool happens to start with it, and that is how a grant ends up
  // wider than what was typed.
  return allowWrites.includes(origin.moduleId) || allowWrites.includes(origin.qualifiedName);
}

/** What became of one module at startup. Reported by the `conduit_status` tool. */
export interface ModuleStatus {
  readonly id: string;
  readonly displayName: string;
  readonly sourceKind: string;
  readonly state: "ready" | "unavailable";
  readonly tools: readonly string[];
  /** Present when the module could not start. Never carries a credential. */
  readonly problem?: string;
  /** The environment variables this module reads, so a fix is actionable. */
  readonly credentials: readonly string[];
}

const DEFAULT_REQUESTS_PER_MINUTE = 20;

/**
 * `??` treats only null and undefined as nullish, so `Number("abc")` would sail
 * straight through it into the rate limiter as NaN. A typo in a flag or an env
 * var has to fail here, loudly, with the offending value quoted.
 */
export function readRequestsPerMinute(env: NodeJS.ProcessEnv): number {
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
