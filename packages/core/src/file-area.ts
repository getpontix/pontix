import { lstatSync, readFileSync } from "node:fs";
import { readFile, readdir, rm, stat } from "node:fs/promises";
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
  /**
   * The connector's own name for the tool that saved it, when a tool call did.
   * What lets a token limited to some tools be given the files of those tools
   * and no others. Absent on files saved before it was recorded: those are not
   * handed to a token limited by tool.
   */
  readonly tool?: string;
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
  const { name, mimeType, size, createdAt, tool } = meta;
  if (typeof name !== "string" || typeof mimeType !== "string") return undefined;
  if (typeof size !== "number" || typeof createdAt !== "number") return undefined;
  return { name, mimeType, size, createdAt, ...(typeof tool === "string" ? { tool } : {}) };
}



/**
 * The one place a stored folder's path is worked out and vetted.
 *
 * Everything that reaches a file or an area folder on disk (locating, listing,
 * deleting, sweeping) goes through here, so the rules cannot drift apart: a
 * malformed area or ref, a path that resolves outside the root, or any link on
 * the way (the area, the `uploads` folder, the folder itself must each be a real
 * directory) is `undefined`, and the caller cannot tell these apart.
 *
 * With a `ref` it is that file's folder; without one it is the folder that
 * holds refs for `kind` (the area itself, or its `uploads`).
 */
export function resolveStoredFolder(dir: string, area: string, kind: StoredFileKind, ref?: string): string | undefined {
  if (!FILE_AREA_PATTERN.test(area)) return undefined;
  if (ref !== undefined && !FILE_REF_PATTERN.test(ref)) return undefined;
  const root = resolve(dir);
  const parent = kind === "upload" ? join(root, area, FILE_UPLOADS_DIR) : join(root, area);
  const folder = ref === undefined ? parent : resolve(parent, ref);
  // Belt and braces: both patterns already exclude separators and dots.
  if (!folder.startsWith(root + sep)) return undefined;
  const walked = kind === "upload" ? [join(root, area), parent] : [join(root, area)];
  try {
    for (const path of ref === undefined ? walked : [...walked, folder]) {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
    }
  } catch {
    return undefined;
  }
  return folder;
}

/**
 * Finds one stored file, or `undefined` when it must not be served: anything
 * `resolveStoredFolder` refuses, an unreadable `meta.json`, or a file past its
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
  const folder = resolveStoredFolder(config.dir, area, kind, ref);
  if (folder === undefined) return undefined;
  try {
    if (lstatSync(join(folder, "meta.json")).isSymbolicLink()) return undefined;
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
  /** Empty for an incomplete upload, which has no readable `meta.json`. */
  readonly name: string;
  readonly mimeType: string;
  /** The blob's real size on disk (for an incomplete upload, what its folder holds). */
  readonly size: number;
  readonly createdAt: number;
  /** Epoch milliseconds; `null` for an upload, which does not expire. */
  readonly expiresAt: number | null;
  /**
   * An upload that was interrupted: its folder holds bytes (they count toward
   * the total) but no complete file. Listed so the owner can delete it; it
   * cannot be downloaded or read by a connector.
   */
  readonly incomplete?: true;
}

async function names(path: string): Promise<string[]> {
  return readdir(path).catch(() => []);
}

/** How long an upload folder that is not a complete file is left alone: an upload in progress looks the same. */
export const INCOMPLETE_UPLOAD_GRACE_MS = 60 * 60 * 1000;

/**
 * Whether a folder is an upload that was left unfinished (no `blob`, or no
 * valid `meta.json`) and has not been touched for the grace period; if so, its
 * size and when it was last touched. `undefined` for a complete upload and for
 * one that may still be arriving. The newest modification of the folder or
 * anything in it counts, because a slow upload keeps writing `blob.part`.
 */
export async function staleIncompleteUpload(
  folder: string,
  now: number,
): Promise<{ readonly bytes: number; readonly touchedAt: number } | undefined> {
  const entries = await names(folder);
  const blob = await stat(join(folder, "blob")).then((info) => info.isFile(), () => false);
  const meta = await readFile(join(folder, "meta.json"), "utf8").then(parseFileMeta, () => undefined);
  if (blob && meta !== undefined) return undefined;
  let touchedAt = await stat(folder).then((info) => info.mtimeMs, () => now);
  for (const entry of entries) {
    touchedAt = Math.max(touchedAt, await stat(join(folder, entry)).then((info) => info.mtimeMs, () => 0));
  }
  if (now - touchedAt < INCOMPLETE_UPLOAD_GRACE_MS) return undefined;
  return { bytes: await folderBytes(folder), touchedAt };
}

/**
 * Every servable file under the root, oldest first within an area and kind
 * (ties by ref, so the order is stable): what a connector stored and still has
 * time to live, and what the owner uploaded, plus any upload that was left
 * unfinished (marked `incomplete`). `area` narrows it to one, `kind` to one
 * origin. Anything `locateStoredFile` would refuse (symlinks, unreadable meta,
 * past retention) is left out, so a listed file can be downloaded, except an
 * `incomplete` entry, which is listed for deletion only.
 */
export async function listStoredFiles(
  config: Pick<FilesConfig, "dir" | "ttlMs">,
  options: { readonly area?: string; readonly kind?: StoredFileKind; readonly now?: number } = {},
): Promise<StoredFileEntry[]> {
  const now = options.now ?? Date.now();
  const found: StoredFileEntry[] = [];
  const areas = options.area === undefined ? (await names(config.dir)).sort() : [options.area];
  for (const area of areas) {
    for (const kind of ["stored", "upload"] as const) {
      if (options.kind !== undefined && options.kind !== kind) continue;
      const parent = resolveStoredFolder(config.dir, area, kind);
      if (parent === undefined) continue;
      const here: StoredFileEntry[] = [];
      for (const ref of await names(parent)) {
        if (!FILE_REF_PATTERN.test(ref)) continue;
        const file = locateStoredFile(config, area, ref, now, kind);
        if (file !== undefined) {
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
          continue;
        }
        if (kind !== "upload") continue;
        const folder = resolveStoredFolder(config.dir, area, kind, ref);
        const stale = folder === undefined ? undefined : await staleIncompleteUpload(folder, now);
        if (stale !== undefined) {
          here.push({
            area,
            ref,
            kind,
            name: "",
            mimeType: "application/octet-stream",
            size: stale.bytes,
            createdAt: stale.touchedAt,
            expiresAt: null,
            incomplete: true,
          });
        }
      }
      found.push(...here.sort((a, b) => a.createdAt - b.createdAt || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)));
    }
  }
  return found;
}

/**
 * Deletes one file's folder. Returns whether there was one to delete.
 *
 * Held to the same rules as serving (`resolveStoredFolder`). Unlike serving it
 * does not care about retention or an unreadable `meta.json`: the owner may
 * always clear out what is no longer a file, an incomplete upload included.
 */
export async function deleteStoredFile(
  config: Pick<FilesConfig, "dir">,
  area: string,
  ref: string,
  kind: StoredFileKind = "stored",
): Promise<boolean> {
  const folder = resolveStoredFolder(config.dir, area, kind, ref);
  if (folder === undefined) return false;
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
