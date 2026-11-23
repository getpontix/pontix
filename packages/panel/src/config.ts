import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Which modules the operator has switched on.
 *
 * Deliberately the *only* thing this file holds. Credentials stay in the
 * environment file `pontix serve` reads, so the panel — the one component
 * exposed to a network — never has a secret to lose. Switching that trade is
 * one decision, not one refactor: see `packages/panel/README.md`.
 */
export interface PanelConfig {
  /** Module ids that are enabled. A module absent from this list is off. */
  readonly enabled: readonly string[];
}

const EMPTY: PanelConfig = { enabled: [] };

export function readConfig(path: string): PanelConfig {
  if (!existsSync(path)) return EMPTY;

  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return EMPTY;
    const enabled = (parsed as { enabled?: unknown }).enabled;
    if (!Array.isArray(enabled)) return EMPTY;
    // Ignore anything that is not a plain id: this file is writable by whoever
    // holds the volume, and it feeds a command line further down.
    return { enabled: enabled.filter((id): id is string => typeof id === "string" && ID.test(id)) };
  } catch {
    // A corrupt file must not stop the panel from starting — the operator needs
    // the panel precisely to fix it.
    return EMPTY;
  }
}

export function writeConfig(path: string, config: PanelConfig): void {
  mkdirSync(dirname(path), { recursive: true });
  // Written aside and renamed, never in place. `pontix serve` follows this file
  // while it runs, and an in-place write is a moment when it is empty or half
  // there; a reader that caught it would see a choice nobody made. A rename
  // swaps the whole file at once, on the same directory so it stays one.
  const staging = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    // 0600: the file says which services a person uses, which is worth as little
    // as possible to anyone else on the machine.
    writeFileSync(staging, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    renameSync(staging, path);
  } catch (error) {
    // Nothing left behind to be mistaken for the config, and the old file, if
    // there was one, is untouched.
    rmSync(staging, { force: true });
    throw error;
  }
}

/** Module ids are package-name segments; nothing else is allowed near a shell. */
export const ID = /^[a-z][a-z0-9-]{0,39}$/;

export function toggle(config: PanelConfig, id: string, on: boolean): PanelConfig {
  const set = new Set(config.enabled);
  if (on) set.add(id);
  else set.delete(id);
  return { enabled: [...set].sort() };
}
