import { statSync } from "node:fs";
import { NO_PERMISSIONS, permissionsKey, type McpServerConfig, type PermissionPolicy, type PermissionProblem, type ThirdPartyConsent, type createLogger } from "@pontix/core";
import { defaultConfigPath, readMcpServers, readPanelChoice, selectEnabled } from "./enabled.js";

/** No file has this stamp, so the next poll reads the file again. */
const NOT_READ = "not read";

/** Often enough to feel immediate, rare enough to be free. The credential poll uses the same. */
const POLL_MS = 2_000;

/**
 * Following the panel's switches while the server runs.
 *
 * Polled, for the reason the credential store is: `fs.watch` misses an atomic
 * rename on some platforms, and the panel writes by rename. A `stat` every two
 * seconds is boring and always right. The timer is unreferenced so a stdio
 * server still exits when its client does.
 *
 * What counts as the choice follows `readPanelChoice`: a deleted file means
 * everything installed, as at startup; a list means those, possibly none; and a
 * file that cannot be read means *nothing changes*, because serving everything
 * because half a file was seen would undo the very switches being followed.
 */
export function watchEnabled(args: {
  /**
   * The modules that were loaded, which is all the file's ids can select from.
   * A function is asked again at every poll, for a server that loads modules
   * while it runs (the module layer adds connectors): a change in the list is
   * looked at like a change in the file, so a module the panel switched on
   * before it was loaded starts as soon as it is.
   */
  readonly installed: readonly string[] | (() => readonly string[]);
  /**
   * What runs when the panel has recorded no choice at all, when it is not every
   * installed module: a connector the module layer added while the server runs
   * must not switch itself on, because nobody chose it. Defaults to `installed`.
   */
  readonly whenNoChoice?: () => readonly string[];
  /** What is being served now, so a change that selects the same set is not applied. */
  readonly applied: readonly string[];
  readonly setEnabled: (ids: readonly string[]) => Promise<void>;
  /**
   * The third-party consent being served now, so an unchanged one is not
   * applied again. With `setThirdPartyConsent` it makes the watcher follow the
   * file's `thirdPartyConsent` as well; without either, only `enabled` is followed.
   */
  readonly thirdPartyConsent?: ThirdPartyConsent;
  readonly setThirdPartyConsent?: (consent: ThirdPartyConsent) => Promise<void>;
  /**
   * The permissions being served now, so an unchanged policy is not applied
   * again. With `setPermissions` it makes the watcher follow the file's
   * `permissions` too. A file that cannot be read changes nothing, and one that
   * becomes readable again is applied, even when the server started without one.
   */
  readonly permissions?: PermissionPolicy;
  readonly setPermissions?: (policy: PermissionPolicy) => Promise<void>;
  /** What did not parse in `permissions`, as it was when the server started, so only a change is logged again. */
  readonly permissionProblems?: readonly PermissionProblem[];
  /**
   * The external MCP servers being run now, so an unchanged `mcpServers` is not
   * applied again. With `setMcpServers` it makes the watcher follow that key too.
   */
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly setMcpServers?: (servers: Readonly<Record<string, McpServerConfig>>) => Promise<void>;
  readonly logger: ReturnType<typeof createLogger>;
  readonly path?: string;
  readonly pollMs?: number;
  /**
   * The file's `panelStamp` taken *before* the choice being served was read.
   * Without it the baseline is taken here, which is after that read, and a
   * switch made in between would never look like a change.
   */
  readonly since?: string;
}): () => void {
  const path = args.path ?? defaultConfigPath();
  let seen = args.since ?? stamp(path);
  let current = key(args.applied);
  let currentConsent = JSON.stringify(sorted(args.thirdPartyConsent ?? {}));
  let currentPermissions = permissionsKey(args.permissions ?? NO_PERMISSIONS);
  let currentMcp = JSON.stringify(args.mcpServers ?? {});
  let running = false;
  const listInstalled = (): readonly string[] =>
    typeof args.installed === "function" ? args.installed() : args.installed;
  let seenInstalled = key(listInstalled());

  /** Never rejects: a failed delivery is logged and the modules go on. */
  const deliver = async (what: string, apply: () => Promise<void> | undefined, done: string): Promise<void> => {
    try {
      await apply();
      args.logger.info(done);
    } catch (error) {
      args.logger.warn(`could not apply the panel's ${what}`, { problem: error instanceof Error ? error.message : String(error) });
    }
  };

  // The permissions and the consent are followed on their own clock, apart from
  // the single-flight job below. A deny saved while an earlier edit is still
  // starting a slow module must not wait for that start: it is read on the next
  // poll and handed to the runtime, which sets it live at once. `seen` stays
  // for the modules, which are not read while a job runs and so are not lost.
  let seenFile = seen;
  // A server that denies everything may have started with a file it could not
  // read, and a file can become readable without its stamp changing (its mode,
  // a volume that was not ready). So it is read again from the first poll.
  if (args.permissions?.denyAll === true) seenFile = seen = NOT_READ;
  let warnedAt: string | undefined;
  let currentProblems = JSON.stringify(args.permissionProblems ?? []);

  const timer = setInterval(() => {
    const now = stamp(path);
    const installed = listInstalled();
    const installedNow = key(installed);
    const fileMoved = now !== seenFile;
    const modulesMoved = (now !== seen || installedNow !== seenInstalled) && !running;
    if (!fileMoved && !modulesMoved) return;
    seenFile = now;
    if (modulesMoved) {
      seen = now;
      seenInstalled = installedNow;
    }

    const choice = readPanelChoice(path);
    if (choice.state === "unreadable") {
      // Read again on the next poll, whatever its stamp says: the edit that
      // could not be read may be a deny. Said once per version of the file.
      seenFile = NOT_READ;
      if (modulesMoved) seen = NOT_READ;
      if (warnedAt !== now) args.logger.warn("the panel config could not be read; keeping the modules and the permissions in force", { path });
      warnedAt = now;
      return;
    }

    // An absent file records no consent and no rules, as it records no choice.
    // That is the behaviour, and it is a quiet way to lose a block: the file
    // being deleted (a volume remounted empty, a clean-up) is said out loud.
    if (choice.state === "none" && fileMoved && args.setPermissions !== undefined && currentPermissions !== permissionsKey(NO_PERMISSIONS)) {
      args.logger.warn("the panel config is gone, so the permissions it held no longer apply; restore it to block again", { path });
    }
    const consent = choice.state === "none" ? {} : choice.consent;
    const consentKey = JSON.stringify(sorted(consent));
    const parsed = choice.state === "none" ? undefined : choice.permissions;
    const policy = parsed?.policy ?? NO_PERMISSIONS;
    const permissionsKeyNow = permissionsKey(policy);

    // Said once per change of what is wrong, also when the rules themselves
    // came out the same: a typo that changes nothing is still worth hearing.
    const problemsKey = JSON.stringify(parsed?.problems ?? []);
    if (fileMoved && args.setPermissions !== undefined && problemsKey !== currentProblems) {
      currentProblems = problemsKey;
      for (const problem of parsed?.problems ?? []) {
        args.logger.warn("a permissions entry in the panel config is not valid", { path: problem.path, reason: problem.reason });
      }
    }

    // Both are handed over now, not queued behind a module job, and the keys are
    // taken as applied now so that the next poll does not hand them over again.
    // The runtime sets them live when it is called and only reconciles in its queue.
    // Neither waits for the other: a setter settles only when that queue gets to
    // it, so a consent held back behind the rules could land after a newer one.
    const deliveries: Promise<void>[] = [];
    if (args.setPermissions !== undefined && permissionsKeyNow !== currentPermissions) {
      currentPermissions = permissionsKeyNow;
      deliveries.push(deliver("permissions", () => args.setPermissions?.(policy), "permissions changed"));
    }
    if (args.setThirdPartyConsent !== undefined && consentKey !== currentConsent) {
      currentConsent = consentKey;
      deliveries.push(deliver("third-party consent", () => args.setThirdPartyConsent?.(consent), "third-party consent changed"));
    }

    if (!modulesMoved) return;
    const wanted = choice.state === "none" ? (args.whenNoChoice?.() ?? installed) : selectEnabled(installed, choice.ids);
    const enabledChanged = key(wanted) !== current;
    // Unreadable here is not "none": the file was readable a moment ago, so a
    // half-written one is not a reason to stop servers that are running.
    const mcp = args.setMcpServers === undefined ? undefined : readMcpServers(path);
    const mcpKey = mcp === undefined ? undefined : JSON.stringify(mcp.servers);
    const mcpChanged = mcpKey !== undefined && mcpKey !== currentMcp;
    if (!enabledChanged && !mcpChanged) return;

    running = true;
    void (async () => {
      // The rules before anything that serves a tool. A module switched on in
      // the same edit that tightened them would otherwise start under the old,
      // laxer rules and be tightened a moment later: for that moment it would
      // answer calls the operator had already blocked.
      await Promise.all(deliveries);
      if (enabledChanged) {
        try {
          await args.setEnabled(wanted);
          current = key(wanted);
          args.logger.info("modules changed", { enabled: wanted.join(",") });
        } catch (error) {
          args.logger.warn("could not apply the panel's modules", {
            problem: error instanceof Error ? error.message : String(error),
          });
        }
      }
      // After the modules, so a server's id is checked against the connectors as they are now.
      if (mcpChanged && mcp !== undefined && mcpKey !== undefined) {
        for (const problem of mcp.errors) args.logger.warn("an MCP server entry in the panel config is not valid", { id: problem.id, reason: problem.reason });
        try {
          await args.setMcpServers?.(mcp.servers);
          currentMcp = mcpKey;
          args.logger.info("mcp servers changed", { servers: Object.keys(mcp.servers).join(",") });
        } catch (error) {
          args.logger.warn("could not apply the panel's MCP servers", {
            problem: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })().finally(() => {
      running = false;
    });
  }, args.pollMs ?? POLL_MS);
  timer.unref();

  return () => clearInterval(timer);
}

/** Key order must not make an unchanged consent look changed. */
function sorted(consent: ThirdPartyConsent): unknown {
  return Object.keys(consent)
    .sort()
    .map((id) => [id, Object.keys(consent[id] ?? {}).sort().map((tool) => [tool, [...(consent[id]?.[tool] ?? [])].sort()])]);
}

const key = (ids: readonly string[]): string => [...ids].sort().join("\0");

/** What `watchEnabled` compares to notice a change; take it before reading the file. */
export const panelStamp = (path: string = defaultConfigPath()): string => stamp(path);

/** Mtime and size together, because a rewrite can land in the same millisecond. */
function stamp(path: string): string {
  try {
    const info = statSync(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "absent";
  }
}
