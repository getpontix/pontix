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
  /**
   * The kinds of other people's data the operator agreed to, per module and per
   * tool. The tool key is the adapter's own name (`search_offers`), not the
   * qualified one a model sees (`infojobs_search_offers`). Absent means none.
   */
  readonly thirdPartyConsent?: PanelConsent;
}

/** Module id, then the adapter's tool name, then the agreed kinds. */
export type PanelConsent = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;

const EMPTY: PanelConfig = { enabled: [] };

/**
 * What reading the file found. `unreadable` means it exists but cannot be
 * trusted as the operator's choices: a parse error, JSON that is not an object,
 * an `enabled` that is not a list, or a read that threw. A readable object that
 * simply has no `enabled` (say, one holding only `thirdPartyConsent`) is `ok`,
 * with no module enabled.
 */
export type ConfigState = "missing" | "ok" | "unreadable";

export interface ConfigRead {
  readonly state: ConfigState;
  /** The empty config unless `ok`, so a reader that does not care can use it as is. */
  readonly config: PanelConfig;
  /** Every key of the document, for a write to carry forward. Empty unless `ok`. */
  readonly document: Readonly<Record<string, unknown>>;
}

/** Thrown by a write when the file is there but unreadable, so nothing replaces it. */
export class ConfigUnreadableError extends Error {
  constructor(readonly path: string) {
    super(`${basename(path)} exists but cannot be read; refusing to overwrite it`);
    this.name = "ConfigUnreadableError";
  }
}

export function inspectConfig(path: string): ConfigRead {
  if (!existsSync(path)) return { state: "missing", config: EMPTY, document: {} };

  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return UNREADABLE;
    const document = parsed as Record<string, unknown>;
    const enabled = "enabled" in document ? document["enabled"] : [];
    if (!Array.isArray(enabled)) return UNREADABLE;
    const consent = readConsent(document["thirdPartyConsent"]);
    // Ignore anything that is not a plain id: this file is writable by whoever
    // holds the volume, and it feeds a command line further down.
    return {
      state: "ok",
      config: {
        enabled: enabled.filter((id): id is string => typeof id === "string" && ID.test(id)),
        ...(Object.keys(consent).length === 0 ? {} : { thirdPartyConsent: consent }),
      },
      document,
    };
  } catch {
    return UNREADABLE;
  }
}

const UNREADABLE: ConfigRead = { state: "unreadable", config: EMPTY, document: {} };

/**
 * For readers. An unreadable file reads as empty so the panel still starts —
 * the operator needs it precisely to fix the file. Writers must not use this:
 * they go through `writeConfig`, which refuses when the file is unreadable.
 */
export function readConfig(path: string): PanelConfig {
  return inspectConfig(path).config;
}

/**
 * Only well-formed entries: a malformed one is dropped, never read as consent,
 * and a tool whose list holds anything but strings is left out whole.
 */
function readConsent(value: unknown): PanelConsent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const consent: Record<string, Record<string, readonly string[]>> = {};
  for (const [moduleId, tools] of Object.entries(value)) {
    if (!ID.test(moduleId) || typeof tools !== "object" || tools === null || Array.isArray(tools)) continue;
    const kept: Record<string, readonly string[]> = {};
    for (const [tool, kinds] of Object.entries(tools)) {
      if (Array.isArray(kinds) && kinds.every((kind) => typeof kind === "string")) kept[tool] = kinds as string[];
    }
    if (Object.keys(kept).length > 0) consent[moduleId] = kept;
  }
  return consent;
}

/**
 * Replaces the file with `config`, keeping the keys this panel does not own so
 * a newer file is not trimmed by an older panel. Throws `ConfigUnreadableError`
 * and writes nothing when the file exists but is unreadable: replacing it would
 * silently turn every module off and drop every consent.
 */
export function writeConfig(path: string, config: PanelConfig): void {
  const current = inspectConfig(path);
  if (current.state === "unreadable") throw new ConfigUnreadableError(path);
  mkdirSync(dirname(path), { recursive: true });
  const consent = config.thirdPartyConsent ?? {};
  const { enabled: _enabled, thirdPartyConsent: _consent, ...others } = current.document;
  const document = {
    ...others,
    enabled: config.enabled,
    ...(Object.keys(consent).length === 0 ? {} : { thirdPartyConsent: consent }),
  };
  // Written aside and renamed, never in place. `pontix serve` follows this file
  // while it runs, and an in-place write is a moment when it is empty or half
  // there; a reader that caught it would see a choice nobody made. A rename
  // swaps the whole file at once, on the same directory so it stays one.
  const staging = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    // 0600: the file says which services a person uses, which is worth as little
    // as possible to anyone else on the machine.
    writeFileSync(staging, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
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
  return { ...config, enabled: [...set].sort() };
}

/**
 * Records, or with `kinds` undefined revokes, the operator's agreement for one
 * tool. Empty tool and module objects are dropped, so the file never keeps a
 * trace of a consent that was withdrawn. `enabled` is untouched.
 */
export function setConsent(
  config: PanelConfig,
  moduleId: string,
  tool: string,
  kinds: readonly string[] | undefined,
): PanelConfig {
  const consent: Record<string, Record<string, readonly string[]>> = {};
  for (const [id, tools] of Object.entries(config.thirdPartyConsent ?? {})) consent[id] = { ...tools };
  const tools = consent[moduleId] ?? {};
  if (kinds === undefined) delete tools[tool];
  else tools[tool] = [...kinds];
  if (Object.keys(tools).length === 0) delete consent[moduleId];
  else consent[moduleId] = tools;
  const { thirdPartyConsent: _old, ...rest } = config;
  return Object.keys(consent).length === 0 ? rest : { ...rest, thirdPartyConsent: consent };
}

/** The agreement for a tool against what it declares today. */
export type ConsentState = "allowed" | "stale" | "none";

export function consentState(
  config: PanelConfig,
  moduleId: string,
  tool: string,
  declared: readonly string[],
): ConsentState {
  const stored = config.thirdPartyConsent?.[moduleId]?.[tool];
  if (stored === undefined) return "none";
  return declared.every((kind) => stored.includes(kind)) ? "allowed" : "stale";
}

/**
 * The adapter's own tool name, from the qualified one `inspect` reports
 * (`<module>_<tool>`). Consent is stored under the bare name.
 */
export function bareToolName(moduleId: string, qualified: string): string {
  const prefix = `${moduleId}_`;
  return qualified.startsWith(prefix) ? qualified.slice(prefix.length) : qualified;
}
