/**
 * The panel's HTTP-callback specifics. The protocol itself (PKCE, the code
 * exchange, endpoint checks) lives in `@pontix/core` so the CLI's login can
 * share it; it is re-exported here so the panel's imports stay in one place.
 */
export {
  OAuthDeclarationError,
  OAuthExchangeError,
  PendingAuthorizations,
  authorizationUrl,
  checkEndpoints,
  exchangeCode,
  plainErrorCode,
  resolveClientId,
  validateOAuthSpec,
  type AuthorizationParams,
  type ExchangeFailure,
  type ExchangeParams,
  type PendingOptions,
} from "@pontix/core";

/** Where the provider sends the browser back to. Also part of `redirect_uri`. */
export const CALLBACK_PATH = "/oauth/callback";

/** The address the panel actually bound, as `server.address()` reported it. */
export interface BoundAddress {
  readonly host: string;
  readonly port: number;
}

/**
 * The URL the provider redirects to.
 *
 * With a `publicUrl` (the operator's `PONTIX_PANEL_PUBLIC_URL`, already
 * validated by `readPublicUrl`) the callback lives on that origin: it is where
 * the operator's browser reaches the panel from. Without one it is built from
 * the bound address, and a wildcard bind becomes `127.0.0.1`: providers refuse a
 * wildcard, and the loopback address is where the operator's browser reaches the
 * panel from the same machine. A bare IPv6 literal needs brackets to be a URL
 * host at all.
 */
export function redirectUriFor(bound: BoundAddress, publicUrl?: string): string {
  if (publicUrl !== undefined) return `${publicUrl}${CALLBACK_PATH}`;
  const wildcard = bound.host === "0.0.0.0" || bound.host === "::";
  const host = wildcard ? "127.0.0.1" : bound.host.includes(":") ? `[${bound.host}]` : bound.host;
  return `http://${host}:${bound.port}${CALLBACK_PATH}`;
}

/**
 * Validates `PONTIX_PANEL_PUBLIC_URL`: the panel's external base URL, used only
 * as the OAuth `redirect_uri`. Operator configuration, never taken from a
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

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * The page the browser lands on after the provider redirects back.
 *
 * Its own small page because this URL is opened by the browser itself, not by
 * the panel's script, so there is nothing to render JSON. No script at all: the
 * panel's policy forbids inline scripts, and there is nothing here to run.
 */
export function resultPage(title: string, message: string): string {
  const escape = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escape(title)}</title></head>` +
    `<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">` +
    `<h1 style="font-size: 1.25rem">${escape(title)}</h1><p>${escape(message)}</p></body></html>`
  );
}
