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
