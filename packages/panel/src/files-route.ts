import { createReadStream, type ReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { FILE_AREA_PATTERN, FILE_REF_PATTERN, locateStoredFile, type FilesConfig } from "@pontix/core";

/** Where a stored file is served from. Behind the session gate. */
export const FILES_PATH = /^\/files\/([^/]+)\/([^/]+)$/;

/** What the panel needs of the file store: where it is and how long files stay. */
export type PanelFiles = Pick<FilesConfig, "dir" | "ttlMs">;

/** The area and ref of a request path, when both are shaped like ones the store writes. */
export function parseFilePath(pathname: string): { area: string; ref: string } | undefined {
  const match = FILES_PATH.exec(pathname);
  if (match === null) return undefined;
  const [, area, ref] = match as unknown as [string, string, string];
  return FILE_AREA_PATTERN.test(area) && FILE_REF_PATTERN.test(ref) ? { area, ref } : undefined;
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
 * `Content-Disposition` for a name that came from a stranger: always an
 * attachment, never inline, with an ASCII fallback for old clients and the real
 * name percent-encoded (RFC 8187) so no byte of it can end the header.
 */
export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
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
  target: { area: string; ref: string },
  /** Replaceable so a test can watch the stream it opens. */
  open: (path: string) => ReadStream = createReadStream,
): void {
  const found = files === undefined ? undefined : locateStoredFile(files, target.area, target.ref);
  if (found === undefined) {
    response.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "no_file" }));
    return;
  }
  // Whatever the sender claimed it is, it is bytes to save, never a page to
  // render: no type to sniff, no script to run, even if it is opened in a tab.
  response.setHeader("content-security-policy", "default-src 'none'; sandbox");
  response.setHeader("cross-origin-resource-policy", "same-origin");
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition(found.meta.name),
    "content-length": String(found.meta.size),
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  // `pipeline` tears both ends down when either fails or closes early, so a
  // client that goes away mid-download cannot leave the file descriptor open.
  // A file gone between the lookup and the read (the sweep) lands here too: the
  // headers are out, so the best that can be done is to end the response short.
  pipeline(open(found.blobPath), response).catch(() => response.destroy());
}
