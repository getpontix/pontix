import type { CredentialField, CredentialSpec } from "./credentials.js";

/**
 * The address of a service the person hosts themselves, and the one place that
 * decides whether it is acceptable.
 *
 * A connector for a self-hosted service (Woodpecker, Gitea, Jellyfin) has no
 * fixed host: each person runs their own. The address they type decides where
 * their token is sent, so the CLI, the panel and the session builder must all
 * hold it to the same rule, and an adapter must only ever see the normalised
 * result. Private hosts and IP addresses are allowed on purpose: a homelab is
 * the point.
 */

/** Why an address was refused, as a stable code a front end can translate. */
export type ServerUrlProblem =
  | "empty"
  | "not_url"
  | "not_https"
  | "userinfo"
  | "query"
  | "fragment"
  | "bad_path"
  | "too_long";

/** An address that is not an acceptable server URL. The message never carries the address. */
export class ServerUrlError extends Error {
  constructor(
    readonly code: ServerUrlProblem,
    message: string,
  ) {
    super(message);
    this.name = "ServerUrlError";
  }
}

const MAX_LENGTH = 2048;

const MESSAGES: Record<ServerUrlProblem, string> = {
  empty: "The server URL is empty. Enter the address of your server, for example https://ci.example.com.",
  not_url: "The server URL is not an address. Enter it in full, for example https://ci.example.com.",
  not_https: "The server URL must start with https://. Plain http is not supported.",
  userinfo: "The server URL must not contain a user name or password.",
  query: "The server URL must not contain a query (?...).",
  fragment: "The server URL must not contain a fragment (#...).",
  bad_path:
    "The server URL path is not allowed: no empty segments, no . or .. segments, and no backslashes, encoded slashes or encoded dots.",
  too_long: `The server URL is longer than ${MAX_LENGTH} characters.`,
};

function refuse(code: ServerUrlProblem): never {
  throw new ServerUrlError(code, MESSAGES[code]);
}

/**
 * Whether a path could reach somewhere other than where it reads. Judged on the
 * text as written, because `new URL` resolves `..`, decodes `%2e` and turns a
 * backslash into a slash, and by then the trick is gone.
 */
function pathIsSafe(path: string): boolean {
  if (/[\\\u0000- \u007f]/.test(path)) return false;
  if (/%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(path)) return false;
  const segments = path.split("/").slice(1);
  // The last segment may be empty (a trailing slash); no other may be.
  return segments.every((segment, index) => (segment !== "" || index === segments.length - 1) && segment !== "." && segment !== "..");
}

/**
 * Checks a server URL and returns it in the one form everything else uses:
 * `https://host[:port]/[sub/path/]`, lower-case host, default port dropped, and
 * always a trailing slash.
 *
 * @throws a `ServerUrlError` naming the first rule it breaks.
 */
export function normalizeServerUrl(raw: string): string {
  const text = raw.trim();
  if (text === "") refuse("empty");
  if (text.length > MAX_LENGTH) refuse("too_long");
  // Judged on the text as written, before anything parses it: `new URL` accepts
  // `https:/host`, turns a backslash into a slash and drops a newline, and each
  // of those would hide a path trick from the checks below.
  if (/[\\\u0000-\u001f\u007f]/.test(text)) refuse("bad_path");
  // The query and the fragment are looked for in the text: `new URL` reports an
  // empty one (`https://h/?`) as none at all.
  if (text.includes("#")) refuse("fragment");
  if (text.includes("?")) refuse("query");
  if (!/^https:\/\//i.test(text)) refuse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? "not_https" : "not_url");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    refuse("not_url");
  }
  if (url.hostname === "") refuse("not_url");
  if (url.username !== "" || url.password !== "" || /^https:\/\/[^/]*@/i.test(text)) refuse("userinfo");
  const written = /^https:\/\/[^/]*(\/.*)?$/i.exec(text)?.[1] ?? "";
  if (written !== "" && !pathIsSafe(written)) refuse("bad_path");
  return `${url.origin}${url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`}`;
}

/** The credential field a connector declared as its server URL, if it did. */
export function serverUrlField(spec: CredentialSpec): CredentialField | undefined {
  return spec.fields.find((field) => field.kind === "serverUrl");
}

/** A connector's server URL declaration is unusable. */
export class ServerUrlDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerUrlDeclarationError";
  }
}

/**
 * Whether the credential fields declare a server URL consistently: at most one,
 * and one a person can be asked for. It is the address the token is sent to, so
 * it is never a secret (it is shown and checked), never optional (a session
 * cannot be built without it) and never filled by the login itself.
 */
export function validateServerUrlField(spec: CredentialSpec): void {
  const declared = spec.fields.filter((field) => field.kind === "serverUrl");
  if (declared.length > 1) {
    throw new ServerUrlDeclarationError(
      `A connector can declare one server URL field; found ${declared.map((field) => `"${field.name}"`).join(", ")}.`,
    );
  }
  const field = declared[0];
  if (field === undefined) return;
  if (field.secret) throw new ServerUrlDeclarationError(`The server URL field "${field.name}" must not be secret.`);
  if (!field.required) throw new ServerUrlDeclarationError(`The server URL field "${field.name}" must be required.`);
  if (field.setBy !== undefined) {
    throw new ServerUrlDeclarationError(`The server URL field "${field.name}" is typed by the person, so it cannot be set by the login.`);
  }
  if (field.testOnly === true) {
    throw new ServerUrlDeclarationError(`The server URL field "${field.name}" cannot be test-only.`);
  }
}

/**
 * A path on the server, appended to the server URL's own path rather than to
 * its origin: a service served under `/ci/` has its API at `/ci/api/...`.
 * Returns the absolute path (`/ci/api/user/token`); `new URL` would silently
 * drop the sub-path of a base that is not followed by a plain segment.
 *
 * @throws a `ServerUrlError` (`bad_path`) when the path would leave the server's own area.
 */
export function serverPath(serverUrl: string, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//") || /[?#]/.test(path) || !pathIsSafe(path)) refuse("bad_path");
  const base = new URL(normalizeServerUrl(serverUrl)).pathname;
  return `${base}${path.slice(1)}`;
}

/** The absolute URL for a path on the server. See `serverPath`. */
export function serverUrlFor(serverUrl: string, path: string): string {
  const normalized = normalizeServerUrl(serverUrl);
  return `${new URL(normalized).origin}${serverPath(normalized, path)}`;
}

/** What to write to one account's slot of the store. */
export interface FieldChanges {
  readonly set: Readonly<Record<string, string>>;
  readonly forget: readonly string[];
}

/**
 * What a write of credential fields must really do, given what is stored now.
 *
 * `incoming` holds the values being written; an empty string means forget the
 * field, as the panel's form does. The server URL among them is checked and
 * stored normalised.
 *
 * **The rule that matters:** when the server URL becomes a different address
 * (or the first one, or is cleared), every secret and every login-made value
 * that is not itself part of this write is dropped with it. Left alone, the
 * token of the old server would be sent to the new address. A secret that is in
 * `incoming` was entered for the new address and stays.
 *
 * Pure, so a caller can run it inside the store's lock: both the panel and the
 * CLI hand it to `SecretStore.update`, which makes the decision and the write
 * one step.
 *
 * @throws a `ServerUrlError` when the incoming address is refused; nothing is planned then.
 */
export function planCredentialWrite(
  spec: CredentialSpec,
  incoming: Readonly<Record<string, string>>,
  stored: (field: string) => string | undefined,
): FieldChanges {
  const set: Record<string, string> = {};
  const forget = new Set<string>();
  for (const [field, value] of Object.entries(incoming)) {
    if (value === "") forget.add(field);
    else set[field] = value;
  }

  const urlField = serverUrlField(spec);
  if (urlField === undefined || !Object.hasOwn(incoming, urlField.name)) return { set, forget: [...forget] };

  const wanted = incoming[urlField.name] as string;
  const next = wanted === "" ? undefined : normalizeServerUrl(wanted);
  if (next !== undefined) set[urlField.name] = next;

  const before = stored(urlField.name);
  let changed = before !== next;
  if (before !== undefined && next !== undefined) {
    try {
      changed = normalizeServerUrl(before) !== next;
    } catch {
      // A stored value that is no longer acceptable is a different address from any good one.
      changed = true;
    }
  }
  if (changed) {
    for (const field of spec.fields) {
      if (field.name === urlField.name || (!field.secret && field.setBy !== "login")) continue;
      if (Object.hasOwn(incoming, field.name)) continue;
      forget.add(field.name);
    }
  }
  return { set, forget: [...forget].filter((field) => !Object.hasOwn(set, field)) };
}
