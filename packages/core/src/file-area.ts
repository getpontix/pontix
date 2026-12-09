import { lstatSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/**
 * Where stored files live and how to find one again, shared by the two halves
 * that touch the directory: the runtime writes into it, the panel serves out of
 * it. Host-side only; it is not part of `@pontix/core/adapter`, because a
 * connector never needs to know a layout it is not allowed to see.
 *
 * Layout: `<root>/<area>/<ref>/blob` and `<root>/<area>/<ref>/meta.json`. The
 * area is the connector (and account); the ref is random. The sender's file name
 * is metadata and never a path component.
 */

/** One connector's area: its id, then `@account` for any account but the primary. */
export const FILE_AREA_PATTERN = /^[a-z][a-z0-9-]{0,39}(@[a-z][a-z0-9]{0,23})?$/;
/** 128 random bits, hex. */
export const FILE_REF_PATTERN = /^[0-9a-f]{32}$/;

export const DEFAULT_FILES_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_FILES_TTL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FilesConfig {
  /** Absolute directory holding every area. */
  readonly dir: string;
  readonly maxBytes: number;
  readonly ttlMs: number;
}

/** What `meta.json` holds. `createdAt` is epoch milliseconds. */
export interface StoredFileMeta {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly createdAt: number;
}

/** The directory name of a connector's area. */
export function fileAreaName(adapterId: string, account?: string): string {
  const area = account === undefined ? adapterId : `${adapterId}@${account}`;
  if (!FILE_AREA_PATTERN.test(area)) throw new Error(`"${area}" cannot be a file area name.`);
  return area;
}

function positive(raw: string | undefined, name: string, fallback: number): number {
  const value = raw?.trim() ?? "";
  if (value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
    throw new Error(`${name} must be a positive whole number.`);
  }
  return parsed;
}

/**
 * The file store's settings from the environment.
 *
 * `PONTIX_FILES_DIR`, else `<PONTIX_DATA_DIR>/files` (the container's volume),
 * else `~/.config/pontix/files`. Throws a plain message on a malformed number,
 * so a typo stops the start instead of silently meaning the default.
 */
export function readFilesConfig(env: NodeJS.ProcessEnv, home: string): FilesConfig {
  const explicit = env["PONTIX_FILES_DIR"]?.trim() ?? "";
  const data = env["PONTIX_DATA_DIR"]?.trim() ?? "";
  const dir =
    explicit !== "" ? explicit : data !== "" ? join(data, "files") : join(home, ".config", "pontix", "files");
  return {
    dir: resolve(dir),
    maxBytes: positive(env["PONTIX_FILES_MAX_BYTES"], "PONTIX_FILES_MAX_BYTES", DEFAULT_FILES_MAX_BYTES),
    ttlMs: positive(env["PONTIX_FILES_TTL_DAYS"], "PONTIX_FILES_TTL_DAYS", DEFAULT_FILES_TTL_DAYS) * DAY_MS,
  };
}

/** `meta.json` as written, or `undefined` for anything that is not one. */
export function parseFileMeta(text: string): StoredFileMeta | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const meta = value as Record<string, unknown>;
  const { name, mimeType, size, createdAt } = meta;
  if (typeof name !== "string" || typeof mimeType !== "string") return undefined;
  if (typeof size !== "number" || typeof createdAt !== "number") return undefined;
  return { name, mimeType, size, createdAt };
}

/**
 * Finds one stored file, or `undefined` when it must not be served: a malformed
 * area or ref, nothing there, a symlink anywhere along the way, a path that
 * resolves outside the root, an unreadable `meta.json`, or a file past its
 * retention. The caller cannot tell these apart, which is the point.
 */
export function locateStoredFile(
  config: Pick<FilesConfig, "dir" | "ttlMs">,
  area: string,
  ref: string,
  now: number = Date.now(),
): { readonly blobPath: string; readonly meta: StoredFileMeta } | undefined {
  if (!FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)) return undefined;
  const root = resolve(config.dir);
  const folder = resolve(root, area, ref);
  // Belt and braces: both patterns already exclude separators and dots.
  if (!folder.startsWith(root + sep)) return undefined;
  try {
    for (const path of [join(root, area), folder, join(folder, "meta.json"), join(folder, "blob")]) {
      const info = lstatSync(path);
      if (info.isSymbolicLink()) return undefined;
    }
    if (!lstatSync(join(folder, "blob")).isFile()) return undefined;
    const meta = parseFileMeta(readFileSync(join(folder, "meta.json"), "utf8"));
    if (meta === undefined || meta.createdAt + config.ttlMs <= now) return undefined;
    return { blobPath: join(folder, "blob"), meta };
  } catch {
    return undefined;
  }
}
