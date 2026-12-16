import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { editPermissions, type PermissionEdit, type PermissionEditResult } from "./permission-edit.js";
import {
  MODULE_ID,
  dropAccountGrants,
  parseMcpServers,
  parseThirdPartyConsent,
  type McpServerConfig,
  type ThirdPartyConsent,
} from "@pontix/core";

/**
 * What the operator chose: which modules are on, the consent they gave, and the
 * external MCP servers they connected.
 *
 * Deliberately no secrets. Connector credentials stay in the environment file
 * `pontix serve` reads, and an MCP server's secrets live in the `SecretStore`
 * (this file only names them), so the panel — the one component exposed to a
 * network — never has a secret to lose. Switching that trade is one decision,
 * not one refactor: see `packages/panel/README.md`.
 */
export interface PanelConfig {
  /** Module ids that are enabled. A module absent from this list is off. */
  readonly enabled: readonly string[];
  /**
   * The kinds of other people's data the operator agreed to, per module and per
   * tool. The tool key is the adapter's own name (`search_offers`), not the
   * qualified one a model sees (`infojobs_search_offers`). Absent means none.
   */
  readonly thirdPartyConsent?: ThirdPartyConsent;
  /**
   * External MCP servers Pontix connects to as a client (#176), by server id.
   * Absent means none. Holds references to secrets, never their values.
   */
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  /**
   * The file's `permissions` exactly as it is, unparsed, so the page can show
   * what the rules do. For reading only: a write keeps the file's value unless
   * it is given `WriteOptions.permissions`, whatever is here.
   */
  readonly permissions?: unknown;
}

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
    const consent = parseThirdPartyConsent(document["thirdPartyConsent"]);
    // A bad server entry is dropped, not the file: one typo must not turn every
    // module off. The panel API reports the reasons; here they are not needed.
    const { servers } = parseMcpServers(document["mcpServers"]);
    // Ignore anything that is not a plain id: this file is writable by whoever
    // holds the volume, and it feeds a command line further down.
    return {
      state: "ok",
      config: {
        enabled: enabled.filter((id): id is string => typeof id === "string" && ID.test(id)),
        ...(Object.keys(consent).length === 0 ? {} : { thirdPartyConsent: consent }),
        ...(Object.keys(servers).length === 0 ? {} : { mcpServers: servers }),
        ...("permissions" in document ? { permissions: document["permissions"] } : {}),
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

export interface WriteOptions {
  /**
   * Ids of `mcpServers` entries to delete from the file even though they failed
   * to parse. A write otherwise carries such an entry over verbatim, so without
   * this an unparseable entry could never be removed from the panel. Has an
   * effect only together with `config.mcpServers`.
   */
  readonly dropMcpServers?: readonly string[];
  /**
   * The `permissions` key to write, for a caller that edits it: `undefined`
   * removes the key. Absent from the options means the file's value is
   * kept as it was, unparsed, which is what every other write does, so the panel
   * never trims rules it did not touch.
   */
  readonly permissions?: unknown;
}

/**
 * Replaces the file with `config`, keeping the keys this panel does not own so
 * a newer file is not trimmed by an older panel. Throws `ConfigUnreadableError`
 * and writes nothing when the file exists but is unreadable: replacing it would
 * silently turn every module off and drop every consent.
 */
export function writeConfig(path: string, config: PanelConfig, options: WriteOptions = {}): void {
  const current = inspectConfig(path);
  if (current.state === "unreadable") throw new ConfigUnreadableError(path);
  mkdirSync(dirname(path), { recursive: true });
  const consent = config.thirdPartyConsent ?? {};
  const servers = serversToWrite(current.document["mcpServers"], config.mcpServers, options.dropMcpServers ?? []);
  const { enabled: _enabled, thirdPartyConsent: _consent, mcpServers: _servers, ...others } = current.document;
  // Carried over with the other keys this function does not own, unless the
  // caller names a value for it.
  const { permissions: keptPermissions, ...withoutPermissions } = others;
  const permissions = "permissions" in options ? options.permissions : keptPermissions;
  const document = {
    ...withoutPermissions,
    ...(permissions === undefined ? {} : { permissions }),
    enabled: config.enabled,
    ...(Object.keys(consent).length === 0 ? {} : { thirdPartyConsent: consent }),
    ...(servers === undefined ? {} : { mcpServers: servers }),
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

/**
 * Removes an account's panel write grants from `permissions`, for when the
 * account is removed: an account added later under the same name must not
 * inherit them. Its denies stay, and nothing is written when there was nothing
 * to drop, so a file without `permissions` is never touched. Throws
 * `ConfigUnreadableError` for a file that exists and cannot be read.
 */
export function forgetAccountGrants(path: string, moduleId: string, account: string): void {
  const current = inspectConfig(path);
  // Unreadable is refused, not skipped: grants may be in it, and a caller that
  // went on to remove the account would leave them for the next one of that name.
  if (current.state === "unreadable") throw new ConfigUnreadableError(path);
  if (current.state === "missing") return;
  const before = current.document["permissions"];
  const after = dropAccountGrants(before, moduleId, account);
  if (after !== before) writeConfig(path, current.config, { permissions: after });
}

/**
 * The `mcpServers` a write leaves in the file. A caller that does not pass the
 * key (a toggle, the first-run choice) leaves the file's servers exactly as they
 * are. A caller that passes it owns the valid entries, but an entry that failed
 * to parse is carried over verbatim unless the caller names that id: a typo in a
 * hand-edited entry must stay there for the owner to fix, not vanish on the next
 * unrelated save. The caller names the ones to delete in `drop`.
 */
function serversToWrite(
  raw: unknown,
  next: PanelConfig["mcpServers"],
  drop: readonly string[],
): unknown {
  // Not ours to change: whatever the file holds, even something unparseable,
  // stays byte for byte as it was.
  if (next === undefined) return raw;
  const rawObject = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const { errors } = parseMcpServers(raw);
  const result: Record<string, unknown> = {};
  for (const { id } of errors) {
    if (Object.hasOwn(rawObject, id) && !Object.hasOwn(next, id) && !drop.includes(id)) {
      Object.defineProperty(result, id, { value: rawObject[id], enumerable: true, writable: true, configurable: true });
    }
  }
  for (const [id, server] of Object.entries(next)) {
    Object.defineProperty(result, id, { value: server, enumerable: true, writable: true, configurable: true });
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

/** Module ids are package-name segments; nothing else is allowed near a shell. */
export const ID = MODULE_ID;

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

/**
 * Applies one edit to a connector's `permissions` and writes it, unless it
 * changes nothing or cannot be done safely (then nothing is written and the
 * reason is returned). Throws `ConfigUnreadableError` for a file that exists and
 * cannot be read.
 */
export function changePermissions(path: string, moduleId: string, edit: PermissionEdit): PermissionEditResult {
  const current = inspectConfig(path);
  if (current.state === "unreadable") throw new ConfigUnreadableError(path);
  const result = editPermissions(current.document["permissions"], moduleId, edit);
  if (result.ok && result.changed) writeConfig(path, current.config, { permissions: result.permissions });
  return result;
}
