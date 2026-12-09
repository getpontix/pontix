/**
 * Picking up a file from a link opened outside the panel.
 *
 * The session cookie is `SameSite=Strict`, so a link in a chat client reaches
 * `/files/...` without it. The server answers a navigation like that with a
 * redirect to `/#download=<area>/<ref>`; the page, once it holds a session,
 * fetches the file itself and saves it. The shapes accepted here are the same
 * ones the server accepts, so a hand-edited fragment cannot make the page
 * request anything but a file path.
 */

/** Kept equal to core's `FILE_AREA_PATTERN` by a test: the page cannot import node-side code. */
export const AREA = /^[a-z][a-z0-9-]{0,39}(@[a-z][a-z0-9]{0,23})?$/;
export const REF = /^[0-9a-f]{32}$/;

export interface DownloadTarget {
  readonly area: string;
  readonly ref: string;
}

/** The target in a `location.hash`, or `null` when it is not a download request. */
export function parseDownloadHash(hash: string): DownloadTarget | null {
  const match = /^#download=([^/]+)\/([^/]+)$/.exec(hash);
  if (match === null) return null;
  const [, area, ref] = match as unknown as [string, string, string];
  return AREA.test(area) && REF.test(ref) ? { area, ref } : null;
}

/**
 * Takes the pending download out of the address: reads the target and clears
 * the fragment in the same breath, before anything is awaited. Two `load()`s
 * overlapping an in-flight download then cannot both see it, so the file is
 * fetched and saved once.
 */
export function takePendingDownload(read: () => string, clear: () => void): DownloadTarget | null {
  const target = parseDownloadHash(read());
  if (target === null) return null;
  clear();
  return target;
}

/** The name the server gave in `Content-Disposition`, or `fallback`. Prefers the UTF-8 form. */
export function filenameFromDisposition(header: string | null, fallback: string): string {
  if (header === null) return fallback;
  const utf8 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (utf8 !== null) {
    try {
      const decoded = decodeURIComponent((utf8[1] as string).trim());
      if (decoded !== "") return decoded;
    } catch {
      // Malformed escape: fall through to the plain form.
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"/i.exec(header);
  return plain?.[1] !== undefined && plain[1] !== "" ? plain[1] : fallback;
}

export type DownloadOutcome =
  | { readonly outcome: "saved"; readonly name: string }
  | { readonly outcome: "missing" }
  | { readonly outcome: "failed" };

/**
 * Fetches one stored file same-origin and hands it to `save`.
 *
 * 404 is its own outcome because it is the usual one (links expire), and the
 * person deserves to be told so rather than shown a generic failure. A 401 is
 * a failure here: this runs only after sign-in.
 */
export async function downloadStored(
  target: DownloadTarget,
  save: (blob: Blob, name: string) => void,
  fetcher: typeof fetch = fetch,
): Promise<DownloadOutcome> {
  try {
    const response = await fetcher(`/files/${target.area}/${target.ref}`);
    if (response.status === 404) return { outcome: "missing" };
    if (!response.ok) return { outcome: "failed" };
    const name = filenameFromDisposition(response.headers.get("content-disposition"), "download");
    save(await response.blob(), name);
    return { outcome: "saved", name };
  } catch {
    return { outcome: "failed" };
  }
}
