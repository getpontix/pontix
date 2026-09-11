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
   * Write-capable tools stay unregistered unless this is true. Read-only is
   * the default because a wrong write against someone's real account is not
   * an experiment you can undo.
   */
  readonly allowWrites?: boolean | undefined;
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

/**
 * Whether a tool may be registered at all, given what the operator allowed.
 *
 * One predicate, used both to register and to report, because a status that
 * disagreed with what is actually served would be worse than no status.
 */
export function registrable(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  options: ServeOptions,
): boolean {
  if (!tool.readOnly && options.allowWrites !== true) return false;
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true) return false;
  return true;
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
