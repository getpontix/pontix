import type { SupervisorLike } from "./external/hub.js";
import { LEGACY_ACCOUNT, PontixError, isAccountName, type FileStore, type LogLevel, type McpServerConfig, type McpStdioServerConfig, type ThirdPartyConsent } from "@pontix/core";

/** Everything the server needs from the file store: one store per connector, and the sweep. */
export interface FileStoreHost {
  /** The store for one connector account; `account` is absent for the primary. */
  readonly forModule: (adapterId: string, account?: string) => FileStore;
  /** Deletes what is past retention. Best effort: it never throws. Saves also sweep, at most once an hour, without waiting. */
  readonly sweep: () => Promise<void>;
}

/**
 * What the operator asked the server to do, and what follows from it.
 *
 * Its own module because these are the contract: the CLI writes them, the HTTP
 * transport passes them through, and `registrable` is what they *mean* — so the
 * options and the predicate that reads them belong together rather than beside
 * the code that happens to call it.
 */
export interface ServeOptions {
  /**
   * Start with no module at all instead of refusing. For a host that adds
   * modules while it runs (`addModule`), such as a container whose connectors
   * are installed from npm after start. Without it an empty list is a usage
   * error: nothing could ever be served.
   */
  readonly allowEmpty?: boolean | undefined;
  /** The version reported as the MCP `serverInfo.version`; the host's own, since this package cannot know which CLI embeds it. */
  readonly version?: string | undefined;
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
   *
   * Either form may end in `:account` (`wallapop:work`, `wallapop_send:work`)
   * to open it for that account only. Without a suffix a grant covers every
   * account. The tool is registered when any grant matches it; which account
   * may use it is enforced when the call is made.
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
  /**
   * What the operator agreed to from the control panel, one tool at a time:
   * module id, then tool name (unqualified), then the kinds of other people's
   * data they accepted.
   *
   * A tool is served when the consent holds every kind it declares now, so an
   * adapter update that adds a kind withdraws the tool until the operator
   * agrees again. `allowThirdPartyData` stays as "allow every tool". Unlike the
   * other options this one changes while the server runs, via `setThirdPartyConsent`.
   */
  readonly thirdPartyConsent?: ThirdPartyConsent | undefined;
  /**
   * The ids of the modules to serve, out of the adapters handed in. Omit it and
   * every one of them is served.
   *
   * The rest are loaded but not started: their credentials are resolved (that
   * has to happen before the environment is scrubbed), and they open no session
   * and call nothing upstream until `setEnabled` names them. An empty list is a
   * valid answer and serves no modules, only `pontix_status`.
   */
  readonly enabled?: readonly string[] | undefined;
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
  /**
   * `accounts.json`, which names each module's primary account.
   *
   * Omit it and every module's primary account is called `principal`, which is
   * what keeps a bare library call hermetic: nothing is read from the user's
   * home. The CLI passes `defaultAccountsPath(home)`.
   */
  readonly accountsPath?: string | undefined;
  /**
   * Where the cross-process session locks live, for connectors that declare
   * `exclusiveSession`. Omit it and no lock is taken, which keeps a bare library
   * call hermetic; the CLI passes `~/.config/pontix/locks`.
   */
  readonly locksDir?: string | undefined;
  /**
   * Where `AdapterContext.files` stores. Omit it and every save refuses, which
   * keeps a bare library call from writing into the user's home.
   */
  readonly files?: FileStoreHost | undefined;
  /**
   * The external MCP servers to connect to, as `parseMcpServers` read them from
   * `panel.json`. Only the enabled ones run. They change while the server runs
   * via `setMcpServers`. Omit it and none is started.
   */
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>> | undefined;
  /**
   * Where external stdio servers are installed. Defaults to `PONTIX_MCP_SERVERS_DIR`,
   * else `<PONTIX_DATA_DIR>/mcp-servers`; with neither, such a server is reported
   * unavailable rather than installed somewhere unexpected.
   */
  readonly mcpServersDir?: string | undefined;
  /** Rotate the audit log at this size, in bytes. For tests; defaults to 10 MiB. */
  readonly auditMaxBytes?: number | undefined;
  /** Starts an external server in place of installing and spawning it. For tests. */
  readonly mcpSupervisors?: ((id: string, config: McpStdioServerConfig) => SupervisorLike) | undefined;
  /** A ready-made lock provider, in place of `locksDir`. For tests. */
  readonly sessionLocks?: SessionLocks | undefined;
  /** How often an account waiting on another process's lock asks again, in ms. */
  readonly lockPollMs?: number | undefined;
  /** How long a credential reload of an exclusive connector waits for calls in flight, in ms. */
  readonly drainMs?: number | undefined;
}

// The type lives in core, shared with the panel that writes it and the CLI that reads it.
export type { ThirdPartyConsent };

/** A lock this process holds. Releasing it is the owner's alone. */
export interface HeldSessionLock {
  readonly acquired: true;
  release(): Promise<void>;
}

/**
 * The lock is not ours to take right now. Either somebody running holds it, and
 * the pid says who, or it is being contested and nobody can be named yet (two
 * processes broke the same dead lock, or the attempts ran out): ask again.
 */
export type BusySessionLock =
  | { readonly acquired: false; readonly reason: "held"; readonly heldBy: number }
  | { readonly acquired: false; readonly reason: "contended" };

/**
 * One lock per (module, account), for connectors whose upstream allows a single
 * live connection. Taken before the session opens and given back after its
 * final close.
 */
export interface SessionLocks {
  /** This process's pid, so a caller can tell "another process" from "this one". */
  readonly pid: number;
  tryAcquire(key: string): Promise<HeldSessionLock | BusySessionLock>;
}

/** Where a tool lives, which is what a write grant is matched against. */
export interface ToolOrigin {
  readonly moduleId: string;
  /** The name a client sees, `<moduleId>_<tool>`. */
  readonly qualifiedName: string;
  /** The adapter's own name for the tool, which consent is stored under. */
  readonly toolName: string;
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
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true && !consented(tool, origin, options)) {
    return { gate: "third_party_data", returns: tool.thirdPartyData };
  }
  return undefined;
}

/** Every kind the tool declares now is among those the operator agreed to for it. */
function consented(
  tool: { readonly name?: string; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: ServeOptions,
): boolean {
  const kinds = options.thirdPartyConsent?.[origin.moduleId]?.[origin.toolName];
  if (kinds === undefined || tool.thirdPartyData === undefined) return false;
  return tool.thirdPartyData.every((kind) => kinds.includes(kind));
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

/**
 * One `--allow-writes` entry: what it opens, and for which account.
 *
 * `undefined` when the account part is not an account name or the target is
 * empty (`:work`), so a malformed entry grants nothing rather than something
 * wider than it says. A trailing colon (`wallapop:`) fails as an empty account.
 */
export function parseWriteGrant(grant: string): { readonly target: string; readonly account?: string } | undefined {
  const colon = grant.indexOf(":");
  if (colon === -1) return { target: grant };
  const account = grant.slice(colon + 1);
  const target = grant.slice(0, colon);
  return target !== "" && isAccountName(account) ? { target, account } : undefined;
}

function writeGranted(origin: ToolOrigin, allowWrites: ServeOptions["allowWrites"]): boolean {
  return matchingGrants(origin, allowWrites) !== "none";
}

/**
 * Whether this account may use a write tool the registration already let in.
 *
 * Registration asks only whether any grant matches the tool; this asks about
 * the account the call is for, which is only known at call time.
 */
export function writeGrantedFor(
  origin: ToolOrigin,
  /** The account slot the call runs on: the empty string is the primary account. */
  slot: string,
  allowWrites: ServeOptions["allowWrites"],
  /** What the primary was called when the server started, which is what a grant's name meant. */
  boundPrimary: string,
  /** Whether `default` meant the primary when the server started, as it did before the primary was `principal`. */
  legacyPrimary = false,
): boolean {
  const matched = matchingGrants(origin, allowWrites);
  if (matched === "all") return true;
  if (matched === "none") return false;
  // Grants are bound to slots, not to names: `wallapop:maria` meant the slot
  // that was called maria when the server started. Naming the primary `maria`
  // later makes the primary a different thing called maria, not that slot.
  return matched.some((name) => (name === boundPrimary || (legacyPrimary && name === LEGACY_ACCOUNT) ? "" : name) === slot);
}

/** `all` for every account, otherwise the accounts the matching grants name. */
function matchingGrants(origin: ToolOrigin, allowWrites: ServeOptions["allowWrites"]): "all" | "none" | string[] {
  if (allowWrites === true) return "all";
  if (allowWrites === undefined || allowWrites === false) return "none";
  const accounts: string[] = [];
  let any = false;
  for (const grant of allowWrites) {
    const parsed = parseWriteGrant(grant);
    // Exact match on either name. A prefix would let `mercadona_add` open
    // whatever tool happens to start with it, and that is how a grant ends up
    // wider than what was typed.
    if (parsed === undefined || (parsed.target !== origin.moduleId && parsed.target !== origin.qualifiedName)) continue;
    if (parsed.account === undefined) return "all";
    any = true;
    accounts.push(parsed.account);
  }
  return any ? accounts : "none";
}

/** What became of one module at startup. Reported by the `pontix_status` tool. */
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
  /**
   * Every account of this module, the primary one first, as it is now.
   *
   * Additive: the fields above keep describing the module as a whole (`ready`
   * when any account is serving) and `problem` is the primary account's when
   * it is the only one.
   */
  readonly accounts: readonly AccountStatus[];
  /**
   * Stored or environment accounts not served because they carry the
   * primary account's name. Absent when there is none.
   */
  readonly conflicts?: readonly string[];
}

export interface AccountStatus {
  readonly name: string;
  readonly primary: boolean;
  readonly state: "ready" | "unavailable";
  /** Present when this account could not start. Never carries a credential. */
  readonly problem?: string;
}

const DEFAULT_REQUESTS_PER_MINUTE = 20;

/**
 * `??` treats only null and undefined as nullish, so `Number("abc")` would sail
 * straight through it into the rate limiter as NaN. A typo in a flag or an env
 * var has to fail here, loudly, with the offending value quoted.
 */
export function readRequestsPerMinute(env: NodeJS.ProcessEnv): number {
  const raw = env["PONTIX_RATE_LIMIT_RPM"];
  if (raw === undefined || raw === "") return DEFAULT_REQUESTS_PER_MINUTE;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new PontixError(
      "invalid_input",
      `PONTIX_RATE_LIMIT_RPM must be a positive number, got "${raw}"`,
    );
  }
  return value;
}
