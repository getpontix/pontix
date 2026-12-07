import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
  if (!existsSync(path)) return undefined;

  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { enabled?: unknown };
    if (!Array.isArray(parsed.enabled)) return undefined;
    return parsed.enabled.filter((id): id is string => typeof id === "string" && id !== "");
  } catch {
    // A half-written or hand-edited file must not stop the server from
    // starting. Falling back to "no choice recorded" serves everything
    // installed, which is what happened before any panel existed.
    return undefined;
  }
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
 * - `none`: the file is absent, so everything installed is served;
 * - `chosen`: the ids it lists, which may be none;
 * - `unreadable`: it exists and is not a usable choice, so nothing should change.
 */
export type PanelChoice =
  | { readonly state: "none" }
  | { readonly state: "chosen"; readonly ids: readonly string[]; readonly consent: PanelConsent }
  | { readonly state: "unreadable" };

export function readPanelChoice(path = defaultConfigPath()): PanelChoice {
  if (!existsSync(path)) return { state: "none" };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { enabled?: unknown } | null;
    if (parsed === null || !Array.isArray(parsed.enabled)) return { state: "unreadable" };
    return {
      state: "chosen",
      ids: parsed.enabled.filter((id): id is string => typeof id === "string" && id !== ""),
      consent: parseConsent((parsed as { thirdPartyConsent?: unknown }).thirdPartyConsent),
    };
  } catch {
    return { state: "unreadable" };
  }
}

/** Module id, then tool name, then the kinds of other people's data the operator agreed to. */
export type PanelConsent = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

/**
 * The consent a `panel.json` value holds, keeping only what is well formed.
 *
 * Defensive in one direction: a malformed entry is dropped, never read as
 * consent. A tool whose list holds anything but strings is left out whole
 * rather than trimmed, because a half-understood list is not what the operator
 * agreed to.
 */
export function parseConsent(value: unknown): PanelConsent {
  if (!isRecord(value)) return {};
  const consent: Record<string, Record<string, readonly string[]>> = {};
  for (const [moduleId, tools] of Object.entries(value)) {
    if (!isRecord(tools)) continue;
    const kept: Record<string, readonly string[]> = {};
    for (const [tool, kinds] of Object.entries(tools)) {
      if (Array.isArray(kinds) && kinds.every((kind) => typeof kind === "string")) kept[tool] = kinds as string[];
    }
    if (Object.keys(kept).length > 0) consent[moduleId] = kept;
  }
  return consent;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The consent recorded now, for a server that reads it once at startup.
 * Absent, unreadable or without the key all mean no consent.
 */
export function readThirdPartyConsent(path = defaultConfigPath()): PanelConsent {
  const choice = readPanelChoice(path);
  return choice.state === "chosen" ? choice.consent : {};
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
