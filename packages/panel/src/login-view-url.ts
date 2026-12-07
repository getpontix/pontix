import { readFileSync } from "node:fs";

/**
 * The address the panel opens the sign-in browser with: the plain view address
 * plus the viewer's login, so the window opens already signed in.
 *
 * The password lives in a file (the one the browser container reads) and is read
 * here, once, at start. It is only ever put into this URL, which the server hands
 * to the signed-in page and nothing else; no log line, link or error carries it.
 *
 * Returns undefined, with a warning that never names the value, when the file is
 * unreadable or empty: the page then falls back to the plain address and the
 * viewer asks for the password itself.
 */
export function credentialedViewUrl(
  viewUrl: string | undefined,
  passwordFile: string | undefined,
  user: string | undefined,
  warn: (message: string) => void = console.warn,
): string | undefined {
  if (viewUrl === undefined) return undefined;
  const file = passwordFile?.trim() ?? "";
  if (file === "") return undefined;
  let password: string;
  try {
    // Not trimmed beyond a trailing newline an operator's editor may have added:
    // the file is written without one, and the browser sees its bytes as they are.
    password = readFileSync(file, "utf8").replace(/\r?\n$/, "");
  } catch {
    warn(`PONTIX_LOGIN_VIEW_PASSWORD_FILE ${file} could not be read; the sign-in browser link will not be signed in.`);
    return undefined;
  }
  if (password === "") {
    warn(`PONTIX_LOGIN_VIEW_PASSWORD_FILE ${file} is empty; the sign-in browser link will not be signed in.`);
    return undefined;
  }
  // Through URL's setters so reserved characters are encoded correctly.
  const url = new URL(viewUrl);
  url.username = user?.trim() || "pontix";
  url.password = password;
  return url.toString();
}

/**
 * Whether the sign-in viewer would refuse this address: the desktop only accepts
 * plain HTTP where the browser treats the page as a secure context, which means
 * loopback (localhost, *.localhost, 127.0.0.0/8, ::1). Anywhere else it needs HTTPS.
 */
export function isInsecureRemoteViewUrl(viewUrl: string | undefined): boolean {
  if (viewUrl === undefined) return false;
  let url: URL;
  try {
    url = new URL(viewUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host === "[::1]" || host === "::1") return false;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false;
  return true;
}

/** Logs one warning when the viewer address is plain HTTP to another machine. */
export function warnInsecureViewUrl(
  viewUrl: string | undefined,
  warn: (message: string) => void = console.warn,
): void {
  if (!isInsecureRemoteViewUrl(viewUrl)) return;
  warn(
    "PONTIX_LOGIN_VIEW_URL is plain http:// to a host other than this machine. The sign-in browser only accepts plain HTTP on the Docker host itself; from anywhere else it shows \"This application requires a secure connection (HTTPS)\". Use https (port 3001 of the browser service, or a reverse proxy).",
  );
}
