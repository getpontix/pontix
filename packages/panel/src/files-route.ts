import { createReadStream, type ReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FILE_AREA_PATTERN, FILE_REF_PATTERN, contentDisposition, locateStoredFile, sendStoredFile, type FilesConfig, type StoredFileKind } from "@pontix/core";

// The rules for handing a file out live in core, where the REST API uses them too.
export { contentDisposition };

/** Where a stored file is served from. Behind the session gate. */
export const FILES_PATH = /^\/files\/([^/]+)\/(?:(uploads)\/)?([^/]+)$/;

/** What the panel needs of the file store: where it is, how long files stay, and the two size caps. */
export type PanelFiles = FilesConfig;

/** One file a request names: `/files/<area>/<ref>` (a connector's) or `/files/<area>/uploads/<ref>` (the owner's). */
export interface FileTarget {
  readonly area: string;
  readonly ref: string;
  readonly kind: StoredFileKind;
}

/** The target of a request path, when the area and ref are shaped like ones the store writes. */
export function parseFilePath(pathname: string): FileTarget | undefined {
  const match = FILES_PATH.exec(pathname);
  if (match === null) return undefined;
  const [, area, uploads, ref] = match as unknown as [string, string, string | undefined, string];
  if (!FILE_AREA_PATTERN.test(area) || !FILE_REF_PATTERN.test(ref)) return undefined;
  return { area, ref, kind: uploads === undefined ? "stored" : "upload" };
}

/**
 * Whether a request is the browser navigating to a page, as opposed to a script
 * fetching. A link opened from a chat client is the former, and arrives without
 * the session cookie (`SameSite=Strict` withholds it on a cross-site navigation).
 */
export function isNavigation(request: IncomingMessage): boolean {
  const accept = request.headers.accept ?? "";
  return request.method === "GET" && accept.toLowerCase().includes("text/html");
}

/** Where the panel app picks a download up once signed in. */
export function downloadHash(area: string, ref: string): string {
  return `/#download=${area}/${ref}`;
}

/**
 * Streams one stored file, or answers 404 for anything that is not a live one.
 * Every refusal reads the same on purpose: a caller learns nothing about which
 * refs exist.
 */
export function serveStoredFile(
  request: IncomingMessage,
  response: ServerResponse,
  files: PanelFiles | undefined,
  target: FileTarget,
  /** Replaceable so a test can watch the stream it opens. */
  open: (path: string) => ReadStream = createReadStream,
): void {
  const found = files === undefined ? undefined : locateStoredFile(files, target.area, target.ref, Date.now(), target.kind);
  if (found === undefined) {
    response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "no_file" }));
    return;
  }
  sendStoredFile(request, response, found, {}, open);
}
