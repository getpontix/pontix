import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DENY_EVERYTHING,
  NO_PERMISSIONS,
  parseMcpServers,
  parsePermissions,
  parseThirdPartyConsent,
  type ParsedMcpServers,
  type ParsedPermissions,
  type ThirdPartyConsent,
} from "@pontix/core";

/**
 * Which modules the operator chose to run.
 *
 * The control panel writes this file and `pontix serve` reads it, which is the
 * only thing that makes the panel's switches mean anything. The format is read
 * directly rather than by importing the panel: the server must not depend on a
 * web interface it does not need, and one small stable JSON file is a cheaper
 * contract than a package dependency.
 *
 * `undefined` means "no choice has been recorded", which is different from "no
 * module was chosen" and is treated differently by the caller.
 */
export function readEnabledIds(path = defaultConfigPath()): readonly string[] | undefined {
  const read = readDocument(path);
  // Absent, and also unreadable: a half-written or hand-edited file must not
  // stop the server from starting. Falling back to "no choice recorded" serves
  // everything installed, which is what happened before any panel existed. (The
  // rules in the same file are stricter about it: see `permissionsAtStartup`.)
  return read.state === "document" ? ids(read.document) : undefined;
}

/**
 * What the file says right now, for a server that is already running.
 *
 * Three answers rather than `readEnabledIds`'s two, because a running server
 * has something to lose that a starting one does not: a file that cannot be read
 * must not be taken for "no choice recorded", which would serve everything
 * installed in the middle of a session. The panel writes the file atomically,
 * but a hand edit, a sync client or a full disk can still leave half of one.
 *
 * - `none`: the file is confirmed absent (ENOENT), so everything installed is
 *   served. A path that cannot be reached (permissions on its folder, a volume
 *   that is not there) is not "absent": it is `unreadable`;
 * - `chosen`: the ids it lists, which may be none;
 * - `unreadable`: it exists and is not a usable choice, so nothing should change.
 */
export type PanelChoice =
  | { readonly state: "none" }
  | {
      readonly state: "chosen";
      readonly ids: readonly string[];
      readonly consent: ThirdPartyConsent;
      /** Read from the same bytes as the rest, so a choice and its rules are never from two different files. */
      readonly permissions: ParsedPermissions;
    }
  | { readonly state: "unreadable" };

export function readPanelChoice(path = defaultConfigPath()): PanelChoice {
  const read = readDocument(path);
  if (read.state === "absent") return { state: "none" };
  if (read.state === "unreadable") return { state: "unreadable" };
  const { document } = read;
  return {
    state: "chosen",
    ids: ids(document),
    consent: parseThirdPartyConsent(document["thirdPartyConsent"]),
    permissions: parsePermissions(document["permissions"]),
  };
}

/**
 * The file as the panel reads it: a JSON object whose `enabled`, when present,
 * is a list. An object without `enabled` (a file holding only consent) is a
 * choice of no module, as it is to the panel; anything else is not usable.
 *
 * `absent` only for a confirmed ENOENT. Any other failure to read it (EACCES on
 * the folder, ENOTDIR, an I/O error) is `unreadable`: the file may well be there,
 * with rules in it that cannot be seen.
 */
type Read =
  | { readonly state: "absent" }
  | { readonly state: "unreadable" }
  | { readonly state: "document"; readonly document: Record<string, unknown> };

function readDocument(path: string): Read {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "absent" } : { state: "unreadable" };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { state: "unreadable" };
    const document = parsed as Record<string, unknown>;
    if ("enabled" in document && !Array.isArray(document["enabled"])) return { state: "unreadable" };
    return { state: "document", document };
  } catch {
    return { state: "unreadable" };
  }
}

const ids = (document: Record<string, unknown>): string[] =>
  (Array.isArray(document["enabled"]) ? document["enabled"] : []).filter(
    (id): id is string => typeof id === "string" && id !== "",
  );

/**
 * The external MCP servers the panel recorded (`mcpServers`), parsed.
 *
 * Its own reader rather than a field of `PanelChoice`, because it answers a
 * different question: the choice is about connectors, this is about servers
 * Pontix connects to as a client. An absent file or key is "none configured";
 * a file that cannot be read is `undefined`, which a running server takes as
 * "change nothing" and a starting one as none, the way `readPanelChoice` does.
 * An entry that does not parse is left out and named in `errors`.
 */
export function readMcpServers(path = defaultConfigPath()): ParsedMcpServers | undefined {
  const read = readDocument(path);
  if (read.state === "absent") return { servers: {}, errors: [] };
  return read.state === "document" ? parseMcpServers(read.document["mcpServers"]) : undefined;
}

/**
 * The consent recorded now, for a server that reads it once at startup.
 * Absent, unreadable or without the key all mean no consent.
 */
export function readThirdPartyConsent(path = defaultConfigPath()): ThirdPartyConsent {
  const choice = readPanelChoice(path);
  return choice.state === "chosen" ? choice.consent : {};
}

/**
 * The permissions a server starts with. Unlike a running server, a starting one
 * has no policy to keep when the file cannot be read, and its denies are
 * unknown, so it serves no connector tool at all (and says why, in `problems`).
 * No file means no policy.
 */
export function permissionsAtStartup(choice: PanelChoice, path = defaultConfigPath()): ParsedPermissions {
  if (choice.state === "chosen") return choice.permissions;
  if (choice.state === "none") return { policy: NO_PERMISSIONS, problems: [] };
  return {
    policy: DENY_EVERYTHING,
    problems: [{ path, reason: "exists but cannot be read, so its denies are unknown and no connector tool is served; fix the file" }],
  };
}

/**
 * For a server that names its modules: the file is read once, as the consent is,
 * so what is wrong in it stays wrong until a restart, and the log says so.
 */
export function readPermissions(path = defaultConfigPath()): ParsedPermissions {
  const { policy, problems } = permissionsAtStartup(readPanelChoice(path), path);
  return {
    policy,
    problems: problems.map((problem) => ({ ...problem, reason: `${problem.reason} (read once at start: restart after fixing it)` })),
  };
}

export function defaultConfigPath(): string {
  return (
    process.env["PONTIX_PANEL_CONFIG"] ?? join(homedir(), ".config", "pontix", "panel.json")
  );
}

/**
 * Narrows what was discovered to what was chosen.
 *
 * Three cases, and they are deliberately different:
 * - no file: serve everything installed, exactly as before any panel existed;
 * - a file listing modules: serve those, and ignore names that are not installed;
 * - a file listing none: serve nothing, and let the caller say so.
 */
export function selectEnabled(
  discovered: readonly string[],
  enabled: readonly string[] | undefined,
): readonly string[] {
  if (enabled === undefined) return discovered;
  const chosen = new Set(enabled);
  return discovered.filter((id) => chosen.has(id));
}
