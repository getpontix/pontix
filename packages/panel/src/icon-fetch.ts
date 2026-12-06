import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { link, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ID } from "./config.js";
import { MAX_ICON_BYTES, hasIconFile } from "./icons.js";

/**
 * Downloading a connector's official icon once, from the service's own site.
 *
 * Logos are third-party marks, so this repository and its npm packages never
 * carry one. A connector instead declares `pontix.icon` in its manifest, and
 * the panel fetches that URL the way a browser fetches a favicon, then keeps
 * the file in the icon directory where an operator's own files already live.
 *
 * What makes it safe to do on behalf of whoever runs the panel:
 *
 * - The URL only ever comes from a manifest (an installed package's, or an
 *   official connector's `latest` manifest on npm). Nothing in a request picks it.
 * - `https:` only, one redirect at most and only to `https:`, three seconds in
 *   total, status 200, and the bytes must be the raster type the response
 *   claims. No SVG: it is served from the panel's own origin, where it could
 *   carry script.
 * - A file already standing for the id, of any type, is never replaced.
 * - It never delays a page: callers fire `ensure` and carry on. A failure is
 *   remembered for an hour so a dead URL is not retried on every page load.
 */

export const FETCH_TIMEOUT_MS = 3_000;
export const FAILURE_TTL_MS = 60 * 60 * 1000;

/** The raster types a fetched icon may be, by what the bytes say they are. */
type Kind = "png" | "ico" | "webp" | "jpg";

const EXTENSIONS: ReadonlySet<string> = new Set(["png", "ico", "webp", "jpg", "jpeg"]);

/** `Content-Type` values that name each kind. Parameters are stripped first. */
const CONTENT_TYPES: Readonly<Record<string, Kind>> = {
  "image/png": "png",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "image/ico": "ico",
  "image/webp": "webp",
  "image/jpeg": "jpg",
};

/** What the first bytes of the body say it is, whatever the headers claimed. */
export function sniff(bytes: Uint8Array): Kind | undefined {
  const at = (...expected: number[]): boolean => expected.every((value, index) => bytes[index] === value);
  if (at(0x89, 0x50, 0x4e, 0x47)) return "png";
  if (at(0x00, 0x00, 0x01, 0x00)) return "ico";
  if (at(0xff, 0xd8, 0xff)) return "jpg";
  // RIFF, four bytes of length, WEBP.
  if (at(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "webp";
  }
  return undefined;
}

/**
 * Whether a manifest's icon URL is one the panel will request: `https:`, a
 * named host (no IP literal, no `localhost`), no credentials, a raster
 * extension on the path. The same shape the adapter contract demands, plus the
 * host rule that keeps a manifest from pointing the panel at its own network.
 */
export function isFetchableIconUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "" || host === "localhost" || host.endsWith(".localhost") || isIP(host) !== 0) return false;
  const extension = url.pathname.split(".").pop()?.toLowerCase();
  return extension !== undefined && EXTENSIONS.has(extension);
}

export interface IconFetcherOptions {
  /** The icon directory the panel serves from. */
  readonly dir: string;
  /** Injected by tests; defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Where one line per distinct problem goes. Defaults to stderr. */
  readonly log?: (message: string) => void;
  readonly timeoutMs?: number;
}

export class IconFetcher {
  readonly #dir: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  readonly #timeoutMs: number;
  readonly #inFlight = new Map<string, Promise<void>>();
  readonly #failedUntil = new Map<string, number>();
  #warnedAboutDir = false;

  constructor(options: IconFetcherOptions) {
    this.#dir = options.dir;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? ((message) => console.error(`pontix-panel: ${message}`));
    this.#timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  }

  /**
   * Makes sure the icon for `id` is on its way, and returns at once.
   *
   * Does nothing when the id or URL is malformed, when any file already stands
   * for the id, when this id failed within the last hour, or when a download
   * for it is already running. Never throws and never rejects.
   */
  ensure(id: string, url: unknown): void {
    if (!ID.test(id) || !isFetchableIconUrl(url)) return;
    if (this.#inFlight.has(id)) return;
    if ((this.#failedUntil.get(id) ?? 0) > this.#now()) return;
    if (hasIconFile(this.#dir, id)) return;

    const run = this.#download(id, url)
      .catch((error: unknown) => this.#fail(id, error))
      .finally(() => this.#inFlight.delete(id));
    this.#inFlight.set(id, run);
  }

  /**
   * Resolves when the running downloads finish, or after `maxMs`, whichever is
   * first. For a caller that would rather show an icon on the first load than
   * the second, and must still answer promptly when the network is slow.
   */
  async settled(maxMs: number): Promise<void> {
    if (this.#inFlight.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, maxMs);
    });
    try {
      await Promise.race([Promise.all([...this.#inFlight.values()]).then(() => undefined), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  #fail(id: string, error: unknown): void {
    this.#failedUntil.set(id, this.#now() + FAILURE_TTL_MS);
    if (error instanceof DirectoryError) {
      // Read-only volume, missing permission: said once, not per connector.
      if (!this.#warnedAboutDir) {
        this.#warnedAboutDir = true;
        this.#log(`cannot store connector icons in ${this.#dir} (${error.message}); showing lettering instead`);
      }
    }
  }

  async #download(id: string, url: string): Promise<void> {
    const signal = AbortSignal.timeout(this.#timeoutMs);
    const bytes = await this.#read(url, signal);
    const kind = sniff(bytes.body);
    if (kind === undefined || kind !== bytes.kind) throw new Error("not the image type it claims to be");

    const destination = join(this.#dir, `${id}.${kind}`);
    const staging = join(this.#dir, `.${id}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await mkdir(this.#dir, { recursive: true });
      await writeFile(staging, bytes.body, { flag: "wx", mode: 0o644 });
    } catch (error) {
      await rm(staging, { force: true }).catch(() => undefined);
      throw new DirectoryError(error instanceof Error ? error.message : String(error));
    }

    try {
      // An operator's file may have appeared while this was downloading.
      if (hasIconFile(this.#dir, id)) return;
      try {
        // `link` refuses to replace anything, which `rename` would.
        await link(staging, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
        // A filesystem without hard links: fall back, having just checked.
        if (hasIconFile(this.#dir, id)) return;
        await rename(staging, destination);
      }
    } catch (error) {
      throw new DirectoryError(error instanceof Error ? error.message : String(error));
    } finally {
      await rm(staging, { force: true }).catch(() => undefined);
    }
  }

  /** The body and the kind its `Content-Type` named, after at most one redirect. */
  async #read(url: string, signal: AbortSignal): Promise<{ body: Uint8Array; kind: Kind }> {
    let target = url;
    for (let hop = 0; hop <= 1; hop += 1) {
      const response = await this.#fetch(target, {
        redirect: "manual",
        signal,
        headers: { accept: "image/png,image/*;q=0.8", "user-agent": "pontix-panel" },
      });

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        if (hop === 1 || location === null) throw new Error("too many redirects");
        let next: URL;
        try {
          next = new URL(location, target);
        } catch {
          throw new Error("bad redirect");
        }
        if (next.protocol !== "https:") throw new Error("redirect to a non-https URL");
        target = next.href;
        continue;
      }

      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`status ${response.status}`);
      }
      const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      const kind = CONTENT_TYPES[type];
      if (kind === undefined) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`content type ${type || "missing"} is not a raster image`);
      }
      const declared = Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_ICON_BYTES) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("too large");
      }
      return { body: await readCapped(response, MAX_ICON_BYTES), kind };
    }
    throw new Error("too many redirects");
  }
}

/** Marks a failure to store the file, as opposed to a failure to get it. */
class DirectoryError extends Error {}

/** The body, abandoned the moment it passes `limit` rather than after it is all in memory. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  if (response.body === null) throw new Error("empty body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error("too large");
    }
    chunks.push(value);
  }
  if (total === 0) throw new Error("empty body");
  return Buffer.concat(chunks);
}
