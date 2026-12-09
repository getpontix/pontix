import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FILE_AREA_PATTERN,
  FILE_REF_PATTERN,
  DEFAULT_PANEL_PORT,
  FileStoreFullError,
  FileTooLargeError,
  PontixError,
  fileAreaName,
  parseFileMeta,
  readFilesConfig,
  readPublicUrl,
  type FileSaveInput,
  type FileStore,
  type FilesConfig,
  type StoredFile,
  type StoredFileMeta,
} from "@pontix/core";
import type { FileStoreHost } from "./options.js";

/** How often a save may start the retention sweep; the start-up sweep is separate. */
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** How many random names a save tries before giving up; a collision is as good as impossible. */
export const CLAIM_FOLDER_ATTEMPTS = 5;
const NAME_MAX_CHARS = 100;
const EXTENSION = /^[A-Za-z0-9]{1,8}$/;
// C0 and C1 controls, line/paragraph separators, and the bidi overrides that
// make a name read differently from how it is spelled.
// eslint-disable-next-line no-control-regex
const UNWANTED = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * The name to show for a stored file. Never a path, and never trusted: it comes
 * from whoever sent the file.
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

/** Where the panel is reached, for building links. Throws what `readPublicUrl` throws. */
export function filesBaseUrl(env: NodeJS.ProcessEnv): string {
  const configured = readPublicUrl(env["PONTIX_PANEL_PUBLIC_URL"]);
  if (configured !== undefined) return configured;
  const port = Number(env["PONTIX_PANEL_PORT"]?.trim());
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PANEL_PORT}`;
}

/** What nothing serving files hands out: every save says why it cannot. */
export const refusingFileStore: FileStore = {
  save: () =>
    Promise.reject(
      new PontixError("not_supported", "Files can only be stored while the server is running; this command does not store them."),
    ),
};

export interface FileStoreHostOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly now?: () => number;
  /** Replaceable so a collision can be tested; 32 hex characters. */
  readonly randomRef?: () => string;
  readonly warn?: (message: string, fields: Record<string, unknown>) => void;
  /** Replaceable so a test can count or stall it. */
  /** Deletes expired files; may report the bytes it freed (an injected one need not). */
  readonly sweeper?: (config: Pick<FilesConfig, "dir" | "ttlMs">, now: number, busy: ReadonlySet<string>) => Promise<number | void>;
  /** Replaceable so a test can make creating a folder fail, whoever runs it. */
  readonly makeDir?: typeof mkdir;
}

/**
 * The disk store. Settings are read from the environment at each use rather
 * than once, so a malformed value fails the save that needed it (with a message
 * naming the variable) instead of stopping every connector from starting.
 */
export function createFileStoreHost(options: FileStoreHostOptions): FileStoreHost {
  const now = options.now ?? Date.now;
  const randomRef = options.randomRef ?? (() => randomBytes(16).toString("hex"));
  const warn = options.warn ?? (() => undefined);
  const sweeper = options.sweeper ?? sweepFiles;
  const makeDir = options.makeDir ?? mkdir;

  /**
   * Runs something that reads the operator's settings or prepares the store.
   * What it throws is a setup problem, not "this process serves no files": the
   * caller gets `invalid_input` with the message that names the variable.
   */
  const configured = <T>(read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error instanceof PontixError) throw error;
      throw new PontixError("invalid_input", error instanceof Error ? error.message : String(error), { cause: error });
    }
  };
  const config = (): FilesConfig => configured(() => readFilesConfig(options.env, options.home));

  /**
   * Bytes held by the whole store. Measured from disk once, on first need, then
   * kept up to date by saves in this process (the panel only reads) and
   * measured again after every sweep, which is what corrects any drift.
   */
  let total: number | undefined;
  const knownTotal = async (dir: string): Promise<number> => {
    total ??= await measureFiles(dir);
    return total;
  };

  /**
   * Measuring from disk while a save is writing would count its bytes twice (or
   * miss them), so a recount waits for the saves in flight to finish.
   */
  let writing = 0;
  let changes = 0;
  /**
   * Ref folders a save in this process is still writing. They have no
   * meta.json yet, so a sweep would date them by the folder's mtime; they are
   * never the sweep's to delete.
   */
  const busy = new Set<string>();
  let stale = false;
  const recount = async (dir: string): Promise<void> => {
    for (;;) {
      if (writing > 0) {
        stale = true;
        return;
      }
      const seen = changes;
      const measured = await measureFiles(dir);
      if (writing === 0 && changes === seen) {
        total = measured;
        stale = false;
        return;
      }
    }
  };

  let lastSweep: number | undefined;
  const sweep = async (): Promise<void> => {
    lastSweep = now();
    try {
      const settings = config();
      const freed = (await sweeper(settings, now(), busy)) ?? 0;
      // Taken off at once: a recount waits while another save is writing, and
      // the space this sweep freed must count for the save that asked for it.
      if (total !== undefined) total = Math.max(0, total - freed);
      await recount(settings.dir);
    } catch (error) {
      warn("file retention sweep failed", { problem: error instanceof Error ? error.message : String(error) });
    }
  };
  /** At most one sweep per interval, and never waited for: a save is not slowed by housekeeping. */
  const sweepIfDue = (): void => {
    if (lastSweep !== undefined && now() - lastSweep < SWEEP_INTERVAL_MS) return;
    void sweep();
  };

  const forModule = (adapterId: string, account?: string): FileStore => ({
    async save(input: FileSaveInput): Promise<StoredFile> {
      const source = openSource(input.bytes);
      try {
        return await store(adapterId, account, input, source);
      } finally {
        // Whatever the outcome, a source that was not read to its end is let
        // go: an upstream download must not stay open because a save was refused.
        await source.release();
      }
    },
  });

  const store = async (adapterId: string, account: string | undefined, input: FileSaveInput, source: ByteSource): Promise<StoredFile> => {
    const settings = config();
    const area = fileAreaName(adapterId, account);
    const base = configured(() => filesBaseUrl(options.env));
    if (input.size !== undefined && input.size > settings.maxBytes) {
      throw new FileTooLargeError(settings.maxBytes, { adapterId });
    }
    // Room for the whole store comes before anything is written. Expired files
    // are the only thing that can make room, so they are swept once, now and
    // waited for, before a save is refused.
    if ((await knownTotal(settings.dir)) + (input.size ?? 0) > settings.maxTotalBytes) {
      await sweep();
      if ((await knownTotal(settings.dir)) + (input.size ?? 0) > settings.maxTotalBytes) {
        throw new FileStoreFullError(settings.maxTotalBytes, { adapterId });
      }
    }
    writing += 1;
    changes += 1;
    try {
      return await write(adapterId, area, base, settings, input, source);
    } finally {
      writing -= 1;
      if (writing === 0 && stale) void recount(settings.dir).catch(() => undefined);
    }
  };

  const write = async (
    adapterId: string,
    area: string,
    base: string,
    settings: FilesConfig,
    input: FileSaveInput,
    source: ByteSource,
  ): Promise<StoredFile> => {
    sweepIfDue();

    // Directories made here are private to the owner. One that already exists
    // is the operator's choice and keeps whatever mode they gave it.
    const areaDir = join(settings.dir, area);
    try {
      await makeDir(areaDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new PontixError("invalid_input", `Cannot prepare the file store at ${settings.dir}: ${error instanceof Error ? error.message : String(error)}`, {
        adapterId,
        cause: error,
      });
    }
    const { ref, folder } = await claimFolder(areaDir, randomRef, adapterId, makeDir, busy);
    let charged = 0;
    try {
      const size = await writeBlob(join(folder, "blob"), source, settings.maxBytes, adapterId, (bytes) => {
        // Counted as it arrives, so a stream that understated its size (or gave
        // none) still cannot take the store past its cap.
        charged += bytes;
        changes += 1;
        total = (total ?? 0) + bytes;
        if (total > settings.maxTotalBytes) throw new FileStoreFullError(settings.maxTotalBytes, { adapterId });
      });
      const meta: StoredFileMeta = {
        name: sanitizeFileName(input.name),
        mimeType: input.mimeType,
        size,
        createdAt: now(),
      };
      await writeFile(join(folder, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
      return {
        ref,
        name: meta.name,
        mimeType: meta.mimeType,
        size,
        expiresAt: new Date(meta.createdAt + settings.ttlMs),
        url: `${base}/files/${area}/${ref}`,
      };
    } catch (error) {
      // Whatever was written is not a file anybody can be given.
      await rm(folder, { recursive: true, force: true });
      changes += 1;
      total = Math.max(0, (total ?? 0) - charged);
      throw error;
    } finally {
      busy.delete(folder);
    }
  };

  return { forModule, sweep };
}

interface ByteSource {
  next(): Promise<IteratorResult<Uint8Array>>;
  /** Lets go of the source unless it was read to its end; calls `return()` at most once and ignores its errors. */
  release(): Promise<void>;
}

function openSource(bytes: Uint8Array | AsyncIterable<Uint8Array>): ByteSource {
  if (bytes instanceof Uint8Array) {
    let given = false;
    return {
      next: async () => (given ? { done: true, value: undefined } : ((given = true), { done: false, value: bytes })),
      release: async () => undefined,
    };
  }
  let iterator: AsyncIterator<Uint8Array> | undefined;
  let ended = false;
  let released = false;
  const open = (): AsyncIterator<Uint8Array> => (iterator ??= bytes[Symbol.asyncIterator]());
  return {
    async next() {
      try {
        const result = await open().next();
        if (result.done === true) ended = true;
        return result;
      } catch (error) {
        ended = true; // a source that threw is finished; `return()` is not owed
        throw error;
      }
    },
    async release() {
      if (released || ended) return;
      released = true;
      try {
        await open().return?.();
      } catch {
        // Closing is best effort; the save's own outcome is what matters.
      }
    },
  };
}

/** Makes `<area>/<ref>/` with a ref nobody else has; a collision is as good as impossible, but is not assumed away. */
async function claimFolder(
  areaDir: string,
  randomRef: () => string,
  adapterId: string,
  makeDir: typeof mkdir,
  busy: Set<string>,
): Promise<{ ref: string; folder: string }> {
  for (let attempt = 0; attempt < CLAIM_FOLDER_ATTEMPTS; attempt += 1) {
    const ref = randomRef();
    const folder = join(areaDir, ref);
    // Marked busy before it exists, so no sweep can see it unmarked between
    // its creation and the write; the caller lets go of it when done.
    busy.add(folder);
    try {
      await makeDir(folder, { mode: 0o700 });
      return { ref, folder };
    } catch (error) {
      busy.delete(folder);
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new PontixError("invalid_input", `Cannot prepare the file store at ${areaDir}: ${error instanceof Error ? error.message : String(error)}`, {
          adapterId,
          cause: error,
        });
      }
    }
  }
  // Not the caller's input and not an upstream, but the one code that says
  // "nothing was stored and trying again can succeed" (see PontixErrorCode).
  throw new PontixError("upstream_unavailable", "Could not allocate a name for the file; try again.", { adapterId });
}

/**
 * Streams the bytes into `blob.part`, counting them, and renames it to `blob`
 * only when it is whole. Over the cap at any point the write stops and the
 * caller removes the folder, so a partial file is never left or served.
 */
async function writeBlob(
  target: string,
  source: ByteSource,
  maxBytes: number,
  adapterId: string,
  charge: (bytes: number) => void,
): Promise<number> {
  const part = `${target}.part`;
  const handle = await open(part, "wx", 0o600);
  let size = 0;
  try {
    for (let next = await source.next(); next.done !== true; next = await source.next()) {
      size += next.value.byteLength;
      if (size > maxBytes) throw new FileTooLargeError(maxBytes, { adapterId });
      charge(next.value.byteLength);
      await handle.write(next.value);
    }
  } finally {
    await handle.close();
  }
  await rename(part, target);
  return size;
}

/**
 * Removes every file past its retention.
 *
 * Only what looks like ours is touched: an area and a ref of the shapes this
 * store writes. Anything else in the directory is left alone. A folder with no
 * readable `meta.json` (a save that died half way) ages by its own mtime.
 */
export async function sweepFiles(
  config: Pick<FilesConfig, "dir" | "ttlMs">,
  now: number,
  busy: ReadonlySet<string> = new Set(),
): Promise<number> {
  let freed = 0;
  let areas: string[];
  try {
    areas = await readdir(config.dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return freed;
    throw error;
  }
  for (const area of areas) {
    if (!FILE_AREA_PATTERN.test(area)) continue;
    const areaDir = join(config.dir, area);
    let refs: string[];
    try {
      refs = await readdir(areaDir);
    } catch {
      continue;
    }
    for (const ref of refs) {
      if (!FILE_REF_PATTERN.test(ref)) continue;
      const folder = join(areaDir, ref);
      if (busy.has(folder)) continue;
      try {
        const meta = parseFileMeta(await readFile(join(folder, "meta.json"), "utf8").catch(() => ""));
        const created = meta?.createdAt ?? (await stat(folder)).mtimeMs;
        if (created + config.ttlMs <= now) {
          const size = await folderBytes(folder);
          await rm(folder, { recursive: true, force: true });
          freed += size;
        }
      } catch {
        // Gone already, or not ours to read: the next sweep looks again.
      }
    }
  }
  return freed;
}

/** Bytes of the files directly in one ref folder; anything unreadable counts as nothing. */
async function folderBytes(folder: string): Promise<number> {
  let sum = 0;
  for (const file of await readdir(folder).catch(() => [] as string[])) {
    sum += await stat(join(folder, file)).then((info) => (info.isFile() ? info.size : 0), () => 0);
  }
  return sum;
}

/**
 * Bytes held under the store, counting every file in every ref folder (a
 * half-written `blob.part` included). Only folders of the shapes this store
 * writes are looked at; anything unreadable counts as nothing.
 */
export async function measureFiles(dir: string): Promise<number> {
  let sum = 0;
  const names = async (path: string): Promise<string[]> => readdir(path).catch(() => []);
  for (const area of await names(dir)) {
    if (!FILE_AREA_PATTERN.test(area)) continue;
    for (const ref of await names(join(dir, area))) {
      if (!FILE_REF_PATTERN.test(ref)) continue;
      sum += await folderBytes(join(dir, area, ref));
    }
  }
  return sum;
}
