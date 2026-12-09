import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve, sep } from "node:path";
import {
  FILE_AREA_PATTERN,
  FILE_REF_PATTERN,
  FILE_UPLOADS_DIR,
  deleteStoredFile,
  listStoredFiles,
  measureFiles,
  sanitizeFileName,
  type StoredFileEntry,
  type StoredFileKind,
  type StoredFileMeta,
} from "@pontix/core";
import type { PanelFiles } from "./files-route.js";

/**
 * The panel's file area: list what is stored, upload for a connector, delete.
 *
 * Every path here is built from an area and a ref that passed the same patterns
 * the store writes with, never from anything a person typed, and every folder
 * on the way is checked not to be a symlink. A file's own name is a label in
 * `meta.json`; it is never a path component.
 */

/** What `GET /api/files` answers. */
export interface FilesAnswer {
  /** The directory everything lives in. Shown, never changed from here. */
  readonly dir: string;
  readonly maxBytes: number;
  readonly maxTotalBytes: number;
  /** Bytes the store holds right now, uploads included. */
  readonly usedBytes: number;
  /** How long a file a connector stored stays, in milliseconds. Uploads do not expire. */
  readonly ttlMs: number;
  readonly files: readonly StoredFileEntry[];
}

/** What a finished upload answers. */
export interface UploadAnswer {
  readonly area: string;
  readonly ref: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly createdAt: number;
}

export type FilesRoute =
  | { readonly action: "list" }
  | { readonly action: "upload"; readonly area: string }
  | { readonly action: "delete"; readonly area: string; readonly ref: string; readonly kind: StoredFileKind };

const LIST_PATH = "/api/files";
const UPLOAD_PATH = /^\/api\/files\/([^/]+)\/uploads$/;
const DELETE_PATH = /^\/api\/files\/([^/]+)\/(?:(uploads)\/)?([^/]+)$/;

/**
 * Which files route a request is, or `undefined` when it is none of them.
 *
 * A path under `/api/files` whose area or ref is malformed is not a route at
 * all, so it reads as the miss it is and never reaches the disk.
 */
export function parseFilesRoute(method: string | undefined, pathname: string): FilesRoute | undefined {
  if (method === "GET" && pathname === LIST_PATH) return { action: "list" };
  if (method === "POST") {
    const area = UPLOAD_PATH.exec(pathname)?.[1];
    return area !== undefined && FILE_AREA_PATTERN.test(area) ? { action: "upload", area } : undefined;
  }
  if (method === "DELETE") {
    const match = DELETE_PATH.exec(pathname);
    if (match === null) return undefined;
    const [, area, uploads, ref] = match as unknown as [string, string, string | undefined, string];
    if (!FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)) return undefined;
    return { action: "delete", area, ref, kind: uploads === undefined ? "stored" : "upload" };
  }
  return undefined;
}

export interface FilesApiContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly files: PanelFiles;
  /** False when a write must carry the CSRF header; true only for a panel with no front door at all. */
  readonly csrfPassed: boolean;
  /** The areas a connector reads from: every installed module, and each of its accounts. */
  readonly uploadAreas: () => Promise<ReadonlySet<string>>;
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Answers one files route. Never throws: a failure is a status the page can read. */
export async function handleFilesApi(route: FilesRoute, context: FilesApiContext): Promise<void> {
  const { response, files } = context;
  // A failure on disk, or in the lookup of installed connectors, is a status the
  // page can read. What went wrong stays out of the answer: it can hold paths.
  const failed = (status: number, error: string): void => {
    if (!response.headersSent) send(response, status, { error });
    else response.destroy();
  };

  if (route.action === "list") {
    try {
      // One after the other: if the second throws on the spot, the first would be left a rejection nobody handles.
      const list = await listStoredFiles(files);
      const usedBytes = await measureFiles(files.dir);
      const answer: FilesAnswer = {
        dir: files.dir,
        maxBytes: files.maxBytes,
        maxTotalBytes: files.maxTotalBytes,
        usedBytes,
        ttlMs: files.ttlMs,
        files: list,
      };
      send(response, 200, answer);
    } catch {
      failed(500, "files_unreadable");
    }
    return;
  }

  // Writes: the front door's CSRF rule comes before anything is read or removed.
  if (!context.csrfPassed) {
    send(response, 403, { error: "csrf_check_failed" });
    return;
  }

  if (route.action === "delete") {
    try {
      const removed = await deleteStoredFile(files, route.area, route.ref, route.kind);
      if (removed) send(response, 200, { deleted: true });
      else send(response, 404, { error: "no_file" });
    } catch {
      failed(500, "delete_failed");
    }
    return;
  }

  // Only a connector that is installed (and an account it has) has an area to
  // upload into; a typo or a removed connector must not grow a folder.
  let areas: ReadonlySet<string>;
  try {
    areas = await context.uploadAreas();
  } catch {
    // The list comes from the CLI; it being unavailable is not the request's fault.
    failed(502, "connectors_unavailable");
    return;
  }
  if (!areas.has(route.area)) {
    send(response, 404, { error: "unknown_area" });
    return;
  }
  try {
    await receiveUpload(context.request, response, files, route.area);
  } catch {
    failed(500, "upload_failed");
  }
}

/**
 * Bytes the uploads in flight have written so far; the disk count cannot see
 * them all yet. Kept per panel (keyed by its `files` settings object), so two
 * panels over different folders never charge each other.
 */
const ledgers = new WeakMap<PanelFiles, { bytes: number }>();

function ledgerOf(files: PanelFiles): { bytes: number } {
  let ledger = ledgers.get(files);
  if (ledger === undefined) {
    ledger = { bytes: 0 };
    ledgers.set(files, ledger);
  }
  return ledger;
}

/** Bytes of uploads running right now for this panel's store: zero when none is. */
export function uploadsInFlight(files: PanelFiles): number {
  return ledgerOf(files).bytes;
}

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;

/** The name the browser sent in `x-pontix-file-name`, percent-decoded; sanitized by the caller. */
function requestedName(request: IncomingMessage): string {
  const raw = request.headers["x-pontix-file-name"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

function requestedType(request: IncomingMessage): string {
  const type = (request.headers["content-type"] ?? "").split(";")[0]?.trim() ?? "";
  return MIME.test(type) ? type.toLowerCase() : "application/octet-stream";
}

/** Whether a path exists and is something other than a plain directory (a symlink above all). */
async function isNotPlainDirectory(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isSymbolicLink() || !info.isDirectory();
  } catch {
    return false;
  }
}

/** The most of a refused upload's body that is read and thrown away, and for how long, before the socket is dropped. */
const DRAIN_MAX_BYTES = 8 * 1024 * 1024;
const DRAIN_MAX_MS = 5000;

/**
 * Answers a refusal while the client may still be sending.
 *
 * Destroying the request at once would reset the connection and the client
 * would see a network error instead of the reason, and so would closing the
 * connection (`Connection: close` shuts the socket under a client that is still
 * writing: EPIPE). So the answer goes out on the open connection and the rest of
 * the body is read and discarded, up to a limit, before the socket is dropped.
 */
function refuse(request: IncomingMessage, response: ServerResponse, status: number, error: string): void {
  if (!response.headersSent) {
    response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  }
  response.end(JSON.stringify({ error }), () => {
    if (request.destroyed || request.readableEnded) return;
    let seen = 0;
    const timer = setTimeout(() => request.destroy(), DRAIN_MAX_MS);
    timer.unref();
    request.on("data", (chunk: Buffer) => {
      seen += chunk.byteLength;
      if (seen > DRAIN_MAX_BYTES) request.destroy();
    });
    request.on("close", () => clearTimeout(timer));
    request.on("end", () => clearTimeout(timer));
    request.on("error", () => undefined);
    request.resume();
  });
}

class UploadRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/**
 * Streams the request body into `<area>/uploads/<ref>/blob`.
 *
 * Nothing is buffered whole: each chunk is written as it arrives, and the
 * per-file cap and the store's total cap are enforced on the running count, so
 * a client that lies about (or omits) its length cannot get past either. The
 * bytes go to `blob.part` and are renamed only when whole; `meta.json` is
 * written last, which is what makes the file exist for the listing, so a
 * half-finished upload is never shown or served. Whatever fails removes the
 * folder.
 */
async function receiveUpload(request: IncomingMessage, response: ServerResponse, files: PanelFiles, area: string): Promise<void> {
  const declared = Number(request.headers["content-length"]);
  const known = Number.isInteger(declared) && declared >= 0 ? declared : undefined;
  if (known !== undefined && known > files.maxBytes) {
    refuse(request, response, 413, "file_too_large");
    return;
  }

  const ledger = ledgerOf(files);
  let folder: string | undefined;
  let charged = 0;
  try {
    // What the disk holds when this upload begins. Uploads already running have
    // partly counted themselves in it and are added again through the ledger:
    // an over-estimate on purpose, because the cap is the thing not to cross.
    const base = await measureFiles(files.dir);
    if (base + ledger.bytes + (known ?? 0) > files.maxTotalBytes) throw new UploadRefused(507, "store_full");

    const root = resolve(files.dir);
    const areaDir = join(root, area);
    const uploadsDir = join(areaDir, FILE_UPLOADS_DIR);
    // Created private to the owner, like the store's own folders. A symlink in
    // either place is somebody else's layout: refuse rather than write through it.
    // Looked at before anything is created (mkdir would follow a symlink and
    // make the folder on the far side), and again after, for a folder that
    // appeared in between.
    const unsafe = async (): Promise<boolean> => (await isNotPlainDirectory(areaDir)) || (await isNotPlainDirectory(uploadsDir));
    if (await unsafe()) throw new UploadRefused(400, "bad_area");
    await mkdir(uploadsDir, { recursive: true, mode: 0o700 });
    if (await unsafe()) throw new UploadRefused(400, "bad_area");

    let ref = "";
    for (let attempt = 0; folder === undefined; attempt += 1) {
      if (attempt === 5) throw new UploadRefused(503, "no_free_name");
      ref = randomBytes(16).toString("hex");
      const candidate = join(uploadsDir, ref);
      if (!candidate.startsWith(root + sep)) throw new UploadRefused(400, "bad_area");
      try {
        await mkdir(candidate, { mode: 0o700 });
        folder = candidate;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }

    const handle = await open(join(folder, "blob.part"), "wx", 0o600);
    let size = 0;
    try {
      // `destroyOnReturn: false`: leaving the loop on a refusal must not destroy
      // the request, or the answer would be lost to a reset (see `refuse`).
      for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += chunk.byteLength;
        if (size > files.maxBytes) throw new UploadRefused(413, "file_too_large");
        charged += chunk.byteLength;
        ledger.bytes += chunk.byteLength;
        // Counted as it arrives, so a client that lied about its length cannot pass the cap.
        if (base + ledger.bytes > files.maxTotalBytes) throw new UploadRefused(507, "store_full");
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    if (size === 0) throw new UploadRefused(400, "empty_file");
    await rename(join(folder, "blob.part"), join(folder, "blob"));

    const meta: StoredFileMeta = {
      name: sanitizeFileName(requestedName(request)),
      mimeType: requestedType(request),
      size,
      createdAt: Date.now(),
    };
    await writeFile(join(folder, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
    const answer: UploadAnswer = { area, ref, ...meta };
    send(response, 201, answer);
  } catch (error) {
    if (folder !== undefined) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof UploadRefused) refuse(request, response, error.status, error.code);
    // A client that went away mid-upload has nobody to answer (its response is
    // destroyed with the socket); anything else is ours. The request being
    // destroyed says nothing: Node does that once the body has been read.
    else if (!response.destroyed && !response.headersSent) send(response, 500, { error: "upload_failed" });
  } finally {
    ledger.bytes -= charged;
  }
}
