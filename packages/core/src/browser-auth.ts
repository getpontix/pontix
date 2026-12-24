import { isIP } from "node:net";
import type { BrowserAuthSpec } from "./adapter.js";

/** A connector's `browserAuth` declaration is unusable or unsafe to act on. */
export class BrowserAuthDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserAuthDeclarationError";
  }
}

/** Most hosts a token may be sent to: a site has one API, rarely two. */
export const MAX_BROWSER_AUTH_HOSTS = 4;
/** Deepest nested JSON path (`a.b.c`) the host will walk. */
export const MAX_BROWSER_AUTH_PATH_DEPTH = 5;
/** Longest token the host will put in a header; a bigger value is not a token. */
export const MAX_BROWSER_TOKEN_LENGTH = 8192;

const STORAGE_KEY = /^[A-Za-z0-9_.:@$-]{1,128}$/;
const PATH_SEGMENT = /^[A-Za-z0-9_$-]{1,64}$/;
const SCHEME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
/** Object members a walk must never step into, whatever the page stored. */
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

function validatePath(label: string, path: string): void {
  const segments = path.split(".");
  if (segments.length > MAX_BROWSER_AUTH_PATH_DEPTH) {
    throw new BrowserAuthDeclarationError(`browserAuth ${label} is nested more than ${MAX_BROWSER_AUTH_PATH_DEPTH} levels deep.`);
  }
  for (const segment of segments) {
    if (!PATH_SEGMENT.test(segment) || FORBIDDEN_SEGMENTS.has(segment)) {
      throw new BrowserAuthDeclarationError(
        `browserAuth ${label} must be dot-separated names (letters, digits, _ - $), not "${path.slice(0, 40)}".`,
      );
    }
  }
}

/** A bare https origin on a real domain name: the rule for the page and for every host. */
function checkOrigin(label: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BrowserAuthDeclarationError(`The browserAuth ${label} "${value}" is not a URL; it must be an https origin.`);
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new BrowserAuthDeclarationError(`A browserAuth ${label} must be https and carry no credentials.`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || value.includes("?") || value.includes("#")) {
    throw new BrowserAuthDeclarationError(`The browserAuth ${label} "${value}" must be an origin only: no path, query or fragment.`);
  }
  const bare = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0 || bare === "localhost" || !bare.includes(".")) {
    throw new BrowserAuthDeclarationError(`The browserAuth ${label} "${url.origin}" must be a public domain name, not an IP address or localhost.`);
  }
  return url;
}

/**
 * Whether a `browserAuth` declaration is safe to act on.
 *
 * What it controls is which of a site's own hosts the runtime may send the
 * owner's token to, so every limit here narrows that: the page the token is
 * read from and every host it goes to must be declared `browserOrigins`, hosts
 * are bare https origins on a real domain name (never an IP address or
 * `localhost`, which could point back into the operator's network), there are
 * few of them, the header is `authorization` and nothing else, and the storage
 * key and field names are plain bounded strings.
 */
export function validateBrowserAuth(
  spec: BrowserAuthSpec,
  browserOrigins: readonly string[] | undefined,
  declaredBy: { readonly credentials?: { readonly fields: readonly unknown[] }; readonly browserLogin?: unknown } = {},
): void {
  // The token is read in the browser's shared default context, the owner's own window, which holds
  // one sign-in per site: a connector with credentials or a browserLogin could have several accounts
  // that would all silently read the same one.
  if ((declaredBy.credentials?.fields.length ?? 0) > 0 || declaredBy.browserLogin !== undefined) {
    throw new BrowserAuthDeclarationError(
      "A connector with a browserAuth cannot also declare credentials or a browserLogin: it reads the one sign-in kept in the browser's shared default context, which cannot keep one account apart from another.",
    );
  }
  if (browserOrigins === undefined) {
    throw new BrowserAuthDeclarationError("browserAuth needs browserOrigins: the token is read from a page of a declared origin.");
  }
  const declared = new Set<string>();
  for (const entry of browserOrigins) {
    try {
      declared.add(new URL(entry).origin);
    } catch {
      // `validateBrowserOrigins` reports a bad entry; one that is not a URL can match nothing here.
    }
  }
  const origin = checkOrigin("origin", spec.origin);
  if (!declared.has(origin.origin)) {
    throw new BrowserAuthDeclarationError(`The browserAuth origin (${origin.origin}) must be listed in browserOrigins.`);
  }
  if (spec.storage !== "localStorage" && spec.storage !== "sessionStorage") {
    throw new BrowserAuthDeclarationError('browserAuth storage must be "localStorage" or "sessionStorage".');
  }
  if (typeof spec.key !== "string" || !STORAGE_KEY.test(spec.key)) {
    throw new BrowserAuthDeclarationError("browserAuth key must be 1-128 characters: letters, digits and _ . : @ $ - only.");
  }
  if (spec.jsonPath !== undefined) validatePath("jsonPath", spec.jsonPath);
  if (spec.expiresPath !== undefined) {
    if (spec.jsonPath === undefined) {
      throw new BrowserAuthDeclarationError("browserAuth expiresPath needs jsonPath: an expiry is a field of a JSON value.");
    }
    validatePath("expiresPath", spec.expiresPath);
  }
  if (spec.header !== undefined && spec.header !== "authorization") {
    throw new BrowserAuthDeclarationError('browserAuth header can only be "authorization".');
  }
  if (spec.scheme !== undefined && !SCHEME.test(spec.scheme)) {
    throw new BrowserAuthDeclarationError("browserAuth scheme must be a single word such as Bearer; leave it out to send the raw token.");
  }
  if (!Array.isArray(spec.hosts) || spec.hosts.length === 0 || spec.hosts.length > MAX_BROWSER_AUTH_HOSTS) {
    throw new BrowserAuthDeclarationError(`browserAuth hosts must list 1 to ${MAX_BROWSER_AUTH_HOSTS} https origins.`);
  }
  const seen = new Set<string>();
  for (const host of spec.hosts) {
    const url = checkOrigin("host", host);
    if (!declared.has(url.origin)) {
      throw new BrowserAuthDeclarationError(`The browserAuth host ${url.origin} must also be listed in browserOrigins.`);
    }
    if (seen.has(url.origin)) throw new BrowserAuthDeclarationError(`The browserAuth host ${url.origin} is declared twice.`);
    seen.add(url.origin);
  }
  if (spec.signInOrigins !== undefined) {
    if (!Array.isArray(spec.signInOrigins) || spec.signInOrigins.length === 0 || spec.signInOrigins.length > MAX_BROWSER_AUTH_HOSTS) {
      throw new BrowserAuthDeclarationError(`browserAuth signInOrigins must list 1 to ${MAX_BROWSER_AUTH_HOSTS} https origins.`);
    }
    const signIn = new Set<string>();
    for (const entry of spec.signInOrigins) {
      const url = checkOrigin("signInOrigin", entry);
      if (url.origin === origin.origin) {
        throw new BrowserAuthDeclarationError(`The browserAuth signInOrigin ${url.origin} is the origin itself; list only the other hosts the sign-in passes through.`);
      }
      if (signIn.has(url.origin)) throw new BrowserAuthDeclarationError(`The browserAuth signInOrigin ${url.origin} is declared twice.`);
      signIn.add(url.origin);
    }
  }
}

/** The token a page stored, and when it stops being valid when the declaration says where that is written. */
export interface BrowserToken {
  readonly value: string;
  /** Epoch milliseconds, or undefined when no expiry was declared or the stored one is unreadable. */
  readonly expiresAtMs: number | undefined;
}

function walk(root: unknown, path: string): unknown {
  let node = root;
  for (const segment of path.split(".")) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment)) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

/**
 * An expiry as the sites write it, in epoch milliseconds. A number (or a string
 * of digits) below 1e11 is unix **seconds** and anything from 1e11 up is
 * **milliseconds**: 1e11 seconds is the year 5138 and 1e11 ms is 1973, so the
 * two ranges do not overlap for any real expiry. Any other string is read as an
 * ISO 8601 date. What cannot be read is `undefined`, never a guess.
 */
export function parseBrowserTokenExpiry(value: unknown): number | undefined {
  let n: number | undefined;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) n = Number(value);
  else if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  if (n === undefined || !Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

/**
 * The token out of the raw string a storage key holds, as `spec` says to read
 * it: the whole value, or the string at `jsonPath` of a JSON value. Nothing
 * when it is absent, is not what was declared, or is not shaped like a token
 * (printable, no spaces, bounded), so a malformed value can never smuggle a
 * second header line in.
 */
export function extractBrowserToken(raw: string | null | undefined, spec: BrowserAuthSpec): BrowserToken | undefined {
  if (typeof raw !== "string" || raw === "") return undefined;
  let candidate: unknown = raw.trim();
  let expiresAtMs: number | undefined;
  if (spec.jsonPath !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    candidate = walk(parsed, spec.jsonPath);
    if (spec.expiresPath !== undefined) expiresAtMs = parseBrowserTokenExpiry(walk(parsed, spec.expiresPath));
  }
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > MAX_BROWSER_TOKEN_LENGTH) return undefined;
  if (!/^[\x21-\x7e]+$/.test(candidate)) return undefined;
  return { value: candidate, expiresAtMs };
}

/** The header value for a token: `Bearer <token>`, or the raw token when the declaration has no scheme. */
export function browserAuthHeaderValue(spec: BrowserAuthSpec, token: string): string {
  return spec.scheme === undefined ? token : `${spec.scheme} ${token}`;
}
