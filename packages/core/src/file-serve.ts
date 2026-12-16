import { createReadStream, type ReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import type { StoredFileMeta } from "./file-area.js";

/**
 * How a stored file is handed out, for everything that serves one: the panel
 * behind its session, and the REST API behind a token. One set of rules, so a
 * file is never served more loosely by the door that was added later.
 */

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

/** What `locateStoredFile` found. */
export interface LocatedFile {
  readonly blobPath: string;
  readonly meta: StoredFileMeta;
  readonly blobSize: number;
}

/**
 * Streams one file that was already found and allowed.
 *
 * Whatever the sender claimed it is, it is bytes to save, never a page to
 * render: an attachment of unknown type, a policy that allows nothing, and no
 * type to sniff, even if it is opened in a tab. `headers` are the caller's own
 * additions (the REST API's `Cache-Control`).
 */
export function sendStoredFile(
  request: IncomingMessage,
  response: ServerResponse,
  found: LocatedFile,
  headers: Readonly<Record<string, string>> = {},
  /** Replaceable so a test can watch the stream it opens. */
  open: (path: string) => ReadStream = createReadStream,
): void {
  response.setHeader("content-security-policy", "default-src 'none'; sandbox");
  response.setHeader("cross-origin-resource-policy", "same-origin");
  response.writeHead(200, {
    ...headers,
    "content-type": "application/octet-stream",
    "content-disposition": contentDisposition(found.meta.name),
    "content-length": String(found.blobSize),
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
