import { lstatSync, readFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { PontixError } from "./errors.js";

/**
 * Where stored files live and how to find one again, shared by the two halves
 * that touch the directory: the runtime writes into it, the panel serves out of
 * it. Host-side only; it is not part of `@pontix/core/adapter`, because a
 * connector never needs to know a layout it is not allowed to see.
 *
 * Layout: `<root>/<area>/<ref>/blob` and `<root>/<area>/<ref>/meta.json`. The
 * area is the connector (and account); the ref is random. The sender's file name
 * is metadata and never a path component.
 *
 * Files the owner uploads from the panel live beside those, in the same shape
 * but one level down: `<root>/<area>/uploads/<ref>/{blob,meta.json}`. `uploads`
 * is not a ref (it is not 32 hex characters), so everything that walks an area
 * looking for refs, the retention sweep above all, steps over it without a
 * special case: an upload is never expired by the retention. It does count
 * toward the total (`measureFiles`) and the per-file cap.
 */

/** One connector's area: its id, then `@account` for any account but the primary. */
export const FILE_AREA_PATTERN = /^[a-z][a-z0-9-]{0,39}(@[a-z][a-z0-9]{0,23})?$/;
/** 128 random bits, hex. */
export const FILE_REF_PATTERN = /^[0-9a-f]{32}$/;

export const DEFAULT_FILES_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_FILES_TTL_DAYS = 7;
/** The whole store, every area together: a looping tool must not be able to fill the data volume. */
export const DEFAULT_FILES_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
/**
 * The port the panel listens on unless `PONTIX_PANEL_PORT` says otherwise. The
 * panel binds it and the server builds file links from it, so both read this.
 */
export const DEFAULT_PANEL_PORT = 7801;

/** The folder, inside an area, that holds what the owner uploaded. Never a valid ref. */
export const FILE_UPLOADS_DIR = "uploads";

/**
 * Where a stored file came from: `stored` is what a connector saved (and
 * expires), `upload` is what the owner put there (and stays until deleted).
 */
export type StoredFileKind = "stored" | "upload";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FilesConfig {
  /** Absolute directory holding every area. */
  readonly dir: string;
  readonly maxBytes: number;
  /** Cap on everything stored, all areas together. */
  readonly maxTotalBytes: number;
  readonly ttlMs: number;
}

/** What `meta.json` holds. `createdAt` is epoch milliseconds. */
export interface StoredFileMeta {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly createdAt: number;
}

/**
 * The directory name of a connector's area.
 *
 * @throws PontixError `invalid_input` when the id or account could not be a directory name.
 */
export function fileAreaName(adapterId: string, account?: string): string {
  const area = account === undefined ? adapterId : `${adapterId}@${account}`;
  if (!FILE_AREA_PATTERN.test(area)) {
    throw new PontixError("invalid_input", `"${area}" cannot be a file area name.`, { adapterId });
  }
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
 * Where the files live, without looking at any limit. For a reader that only
 * serves what is there and so must not stop over a value it does not use.
 */
export function readFilesDir(env: NodeJS.ProcessEnv, home: string): string {
  const explicit = env["PONTIX_FILES_DIR"]?.trim() ?? "";
  const data = env["PONTIX_DATA_DIR"]?.trim() ?? "";
  const dir =
    explicit !== "" ? explicit : data !== "" ? join(data, "files") : join(home, ".config", "pontix", "files");
  return resolve(dir);
}

/**
 * What a process that serves files needs: the directory, how long a stored
 * file stays, and the two size caps (the panel enforces them on uploads). It
 * never throws. A malformed value reads as its default here, because the server
 * that stores files refuses to save under it, and the panel must still come up
 * to serve what is already there.
 */
export function readFilesServing(env: NodeJS.ProcessEnv, home: string): FilesConfig {
  const lenient = (name: string, fallback: number): number => {
    try {
      return positive(env[name], name, fallback);
    } catch {
      return fallback;
    }
  };
  return {
    dir: readFilesDir(env, home),
    maxBytes: lenient("PONTIX_FILES_MAX_BYTES", DEFAULT_FILES_MAX_BYTES),
    maxTotalBytes: lenient("PONTIX_FILES_MAX_TOTAL_BYTES", DEFAULT_FILES_MAX_TOTAL_BYTES),
    ttlMs: lenient("PONTIX_FILES_TTL_DAYS", DEFAULT_FILES_TTL_DAYS) * DAY_MS,
  };
}

/**
 * The file store's settings from the environment.
 *
 * `PONTIX_FILES_DIR`, else `<PONTIX_DATA_DIR>/files` (the container's volume),
 * else `~/.config/pontix/files`. Throws a plain message on a malformed number,
 * so a typo stops the start instead of silently meaning the default.
 */
export function readFilesConfig(env: NodeJS.ProcessEnv, home: string): FilesConfig {
  return {
    dir: readFilesDir(env, home),
    maxBytes: positive(env["PONTIX_FILES_MAX_BYTES"], "PONTIX_FILES_MAX_BYTES", DEFAULT_FILES_MAX_BYTES),
    maxTotalBytes: positive(env["PONTIX_FILES_MAX_TOTAL_BYTES"], "PONTIX_FILES_MAX_TOTAL_BYTES", DEFAULT_FILES_MAX_TOTAL_BYTES),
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
 *
 * `kind` picks the place: a connector's file (the default) or an owner's
 * upload, which has no retention.
 */
export function locateStoredFile(
  config: Pick<FilesConfig, "dir" | "ttlMs">,
  area: string,
  ref: string,
  now: number = Date.now(),
  kind: StoredFileKind = "stored",
): { readonly blobPath: string; readonly meta: StoredFileMeta; readonly blobSize: number } | undefined {
  if (!FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)) return undefined;
  const root = resolve(config.dir);
  const parent = kind === "upload" ? join(root, area, FILE_UPLOADS_DIR) : join(root, area);
  const folder = resolve(parent, ref);
  // Belt and braces: both patterns already exclude separators and dots.
  if (!folder.startsWith(root + sep)) return undefined;
  try {
    const walked = kind === "upload" ? [join(root, area), parent] : [join(root, area)];
    for (const path of [...walked, folder, join(folder, "meta.json")]) {
      if (lstatSync(path).isSymbolicLink()) return undefined;
    }
    const blob = lstatSync(join(folder, "blob"));
    if (blob.isSymbolicLink() || !blob.isFile()) return undefined;
    const meta = parseFileMeta(readFileSync(join(folder, "meta.json"), "utf8"));
    if (meta === undefined) return undefined;
    if (kind === "stored" && meta.createdAt + config.ttlMs <= now) return undefined;
    return { blobPath: join(folder, "blob"), meta, blobSize: blob.size };
  } catch {
    return undefined;
  }
}

/** One file as the panel lists it. */
export interface StoredFileEntry {
  readonly area: string;
  readonly ref: string;
  readonly kind: StoredFileKind;
  readonly name: string;
  readonly mimeType: string;
  /** The blob's real size on disk. */
  readonly size: number;
  readonly createdAt: number;
  /** Epoch milliseconds; `null` for an upload, which does not expire. */
  readonly expiresAt: number | null;
}

async function names(path: string): Promise<string[]> {
  return readdir(path).catch(() => []);
}

/**
 * Every servable file under the root, oldest first within an area and kind:
 * what a connector stored and still has time to live, and what the owner
 * uploaded. `area` narrows it to one, `kind` to one origin. Anything
 * `locateStoredFile` would refuse (symlinks, unreadable meta, past retention)
 * is left out, so a listed file is one that can be downloaded.
 */
export async function listStoredFiles(
  config: Pick<FilesConfig, "dir" | "ttlMs">,
  options: { readonly area?: string; readonly kind?: StoredFileKind; readonly now?: number } = {},
): Promise<StoredFileEntry[]> {
  const now = options.now ?? Date.now();
  const found: StoredFileEntry[] = [];
  const areas = options.area === undefined ? (await names(config.dir)).sort() : [options.area];
  for (const area of areas) {
    if (!FILE_AREA_PATTERN.test(area)) continue;
    for (const kind of ["stored", "upload"] as const) {
      if (options.kind !== undefined && options.kind !== kind) continue;
      const parent = kind === "upload" ? join(config.dir, area, FILE_UPLOADS_DIR) : join(config.dir, area);
      const here: StoredFileEntry[] = [];
      for (const ref of await names(parent)) {
        if (!FILE_REF_PATTERN.test(ref)) continue;
        const file = locateStoredFile(config, area, ref, now, kind);
        if (file === undefined) continue;
        here.push({
          area,
          ref,
          kind,
          name: file.meta.name,
          mimeType: file.meta.mimeType,
          size: file.blobSize,
          createdAt: file.meta.createdAt,
          expiresAt: kind === "upload" ? null : file.meta.createdAt + config.ttlMs,
        });
      }
      found.push(...here.sort((a, b) => a.createdAt - b.createdAt));
    }
  }
  return found;
}

/**
 * Deletes one file's folder. Returns whether there was one to delete.
 *
 * Held to the same rules as serving: a malformed area or ref, a symlink on the
 * way, or a path outside the root is "nothing there", and nothing is removed.
 * Unlike serving it does not care about retention or an unreadable
 * `meta.json`: the owner may always clear out what is no longer a file.
 */
export async function deleteStoredFile(
  config: Pick<FilesConfig, "dir">,
  area: string,
  ref: string,
  kind: StoredFileKind = "stored",
): Promise<boolean> {
  if (!FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)) return false;
  const root = resolve(config.dir);
  const parent = kind === "upload" ? join(root, area, FILE_UPLOADS_DIR) : join(root, area);
  const folder = resolve(parent, ref);
  if (!folder.startsWith(root + sep)) return false;
  try {
    const walked = kind === "upload" ? [join(root, area), parent] : [join(root, area)];
    for (const path of [...walked, folder]) {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
    }
  } catch {
    return false;
  }
  await rm(folder, { recursive: true, force: true });
  return true;
}

/** Bytes of the files directly in one ref folder; anything unreadable counts as nothing. */
export async function folderBytes(folder: string): Promise<number> {
  let sum = 0;
  for (const file of await names(folder)) {
    sum += await stat(join(folder, file)).then((info) => (info.isFile() ? info.size : 0), () => 0);
  }
  return sum;
}

/**
 * Bytes held under the store, counting every file in every ref folder (a
 * half-written `blob.part` included), connectors' and owner's uploads alike.
 * Only folders of the shapes this store writes are looked at; anything
 * unreadable counts as nothing.
 */
export async function measureFiles(dir: string): Promise<number> {
  let sum = 0;
  for (const area of await names(dir)) {
    if (!FILE_AREA_PATTERN.test(area)) continue;
    for (const parent of [join(dir, area), join(dir, area, FILE_UPLOADS_DIR)]) {
      for (const ref of await names(parent)) {
        if (!FILE_REF_PATTERN.test(ref)) continue;
        sum += await folderBytes(join(parent, ref));
      }
    }
  }
  return sum;
}

const NAME_MAX_CHARS = 100;
const EXTENSION = /^[A-Za-z0-9]{1,8}$/;
// C0 and C1 controls, line/paragraph separators, and the bidi overrides that
// make a name read differently from how it is spelled.
// eslint-disable-next-line no-control-regex
const UNWANTED = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]", "g");

/**
 * The name to show for a stored file. Never a path, and never trusted: it comes
 * from whoever sent the file (a stranger, or the owner's browser).
 *
 * Path parts are dropped (both separators, so `..\..\x` and `../../x` are just
 * `x`), control and direction characters removed, leading dots and spaces
 * stripped, the length capped. The extension survives only when it is 1 to 8
 * letters or digits; anything else is not an extension and its dot becomes `_`.
 */
export function sanitizeFileName(raw: string): string {
  const leaf = raw.replace(UNWANTED, "").split(/[\\/]/).pop() ?? "";
  const cleaned = leaf.replace(/^[.\s]+/, "").replace(/\s+$/, "");
  const dot = cleaned.lastIndexOf(".");
  const tail = dot > 0 ? cleaned.slice(dot + 1) : "";
  const hasExtension = EXTENSION.test(tail);
  const stem = hasExtension ? cleaned.slice(0, dot) : cleaned.replace(/\./g, "_");
  const capped = Array.from(stem.trimEnd()).slice(0, NAME_MAX_CHARS).join("");
  const base = capped === "" ? "file" : capped;
  return hasExtension ? `${base}.${tail}` : base;
}
