/**
 * Validates `PONTIX_PANEL_PUBLIC_URL`: the panel's external base URL, used as the
 * OAuth `redirect_uri` and as the base of file download links. Operator configuration, never taken from a
 * request header. Returns the origin without a trailing slash, or `undefined`
 * when unset. Throws a plain message the panel prints before it opens a socket.
 *
 * `https:` is required, except for a loopback host where `http:` is allowed.
 * A path prefix is refused: the panel serves its routes from `/` only, so a
 * redirect under a prefix would never reach the callback.
 */
export function readPublicUrl(raw: string | undefined, name = "PONTIX_PANEL_PUBLIC_URL"): string | undefined {
  const value = raw?.trim() ?? "";
  if (value === "") return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not an absolute URL. Expected something like https://pontix.example.com.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must start with https:// (or http:// for a loopback host).`);
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol === "http:" && !loopback) {
    throw new Error(`${name} must use https:// unless the host is loopback (127.0.0.1, ::1, localhost).`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error(`${name} must not contain credentials.`);
  }
  if (url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) {
    throw new Error(`${name} must not contain a query or a fragment.`);
  }
  if (url.pathname !== "/") {
    throw new Error(
      `${name} must be the bare address, with no path: the panel is served from / and cannot run under a prefix.`,
    );
  }
  return url.origin;
}
