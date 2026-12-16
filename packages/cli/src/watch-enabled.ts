import { statSync } from "node:fs";
import { NO_PERMISSIONS, permissionsKey, type McpServerConfig, type PermissionPolicy, type ThirdPartyConsent, type createLogger } from "@pontix/core";
import { defaultConfigPath, readMcpServers, readPanelChoice, selectEnabled } from "./enabled.js";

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

  const timer = setInterval(() => {
    const now = stamp(path);
    const installed = listInstalled();
    const installedNow = key(installed);
    if ((now === seen && installedNow === seenInstalled) || running) return;
    seen = now;
    seenInstalled = installedNow;

    const choice = readPanelChoice(path);
    if (choice.state === "unreadable") {
      args.logger.warn("panel config changed and could not be read; keeping the modules being served", { path });
      return;
    }
    const wanted = choice.state === "none" ? (args.whenNoChoice?.() ?? installed) : selectEnabled(installed, choice.ids);
    // An absent file records no consent, as it records no choice.
    const consent = choice.state === "none" ? {} : choice.consent;
    const consentKey = JSON.stringify(sorted(consent));
    // An absent file has no rules, as it records no consent.
    const parsed = choice.state === "none" ? undefined : choice.permissions;
    const policy = parsed?.policy ?? NO_PERMISSIONS;
    const permissionsKeyNow = permissionsKey(policy);
    const permissionsChanged = args.setPermissions !== undefined && permissionsKeyNow !== currentPermissions;
    const enabledChanged = key(wanted) !== current;
    const consentChanged = args.setThirdPartyConsent !== undefined && consentKey !== currentConsent;
    // Unreadable here is not "none": the file was readable a moment ago, so a
    // half-written one is not a reason to stop servers that are running.
    const mcp = args.setMcpServers === undefined ? undefined : readMcpServers(path);
    const mcpKey = mcp === undefined ? undefined : JSON.stringify(mcp.servers);
    const mcpChanged = mcpKey !== undefined && mcpKey !== currentMcp;
    if (!enabledChanged && !consentChanged && !mcpChanged && !permissionsChanged) return;

    running = true;
    void (async () => {
      // The rules before anything that serves a tool. A module switched on in
      // the same edit that tightened them would otherwise start under the old,
      // laxer rules and be tightened a moment later: for that moment it would
      // answer calls the operator had already blocked. Applying them first costs
      // nothing for a module that is about to go away.
      if (permissionsChanged) {
        for (const problem of parsed?.problems ?? []) {
          args.logger.warn("a permissions entry in the panel config is not valid", { path: problem.path, reason: problem.reason });
        }
        try {
          await args.setPermissions?.(policy);
          currentPermissions = permissionsKeyNow;
          args.logger.info("permissions changed");
        } catch (error) {
          args.logger.warn("could not apply the panel's permissions", {
            problem: error instanceof Error ? error.message : String(error),
          });
        }
      }
      // Modules next: a consent for a module that is about to start is read
      // from the options when it registers, and one for a module going away
      // has nothing left to re-register.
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
      if (consentChanged) {
        try {
          await args.setThirdPartyConsent?.(consent);
          currentConsent = consentKey;
          args.logger.info("third-party consent changed");
        } catch (error) {
          args.logger.warn("could not apply the panel's third-party consent", {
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
