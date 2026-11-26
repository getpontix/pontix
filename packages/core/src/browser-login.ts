import type { BrowserLoginSpec } from "./adapter.js";
import type { CredentialSpec } from "./credentials.js";

/** A connector's `browserLogin` declaration is unusable or unsafe to act on. */
export class BrowserLoginDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserLoginDeclarationError";
  }
}

const METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * Whether a declaration is consistent and safe to act on, before a browser opens.
 *
 * The declaration is data from outside this package, and what it controls is
 * which response of which site gets copied into the credential store. So it is
 * held to the narrow shape the contract describes: an https start page, a
 * path with no query and no way to match a neighbouring route, and a target
 * credential the connector declared, which also keeps one connector from
 * naming another connector's field.
 */
export function validateBrowserLoginSpec(spec: BrowserLoginSpec, credentials: CredentialSpec): void {
  let start: URL;
  try {
    start = new URL(spec.startUrl);
  } catch {
    throw new BrowserLoginDeclarationError("The start URL is not a URL; it must be an https address.");
  }
  if (start.protocol !== "https:" || start.hostname === "") {
    throw new BrowserLoginDeclarationError(`The start URL must be https, not ${start.protocol.replace(":", "")}.`);
  }
  if (start.username !== "" || start.password !== "") {
    throw new BrowserLoginDeclarationError("The start URL must not carry credentials.");
  }

  const { method, path, field, into } = spec.capture;
  if (!METHODS.has(method)) {
    throw new BrowserLoginDeclarationError(`The capture method must be one of ${[...METHODS].join(", ")}, uppercase.`);
  }
  if (!path.startsWith("/") || path.startsWith("//") || /[?#]/.test(path)) {
    throw new BrowserLoginDeclarationError("The capture path must start with a single / and carry no query or fragment.");
  }
  if (field === "") {
    throw new BrowserLoginDeclarationError("The capture field is empty; name the response field to keep.");
  }
  if (!credentials.fields.some((candidate) => candidate.name === into)) {
    throw new BrowserLoginDeclarationError(`The capture target "${into}" is not a declared credential field.`);
  }
}

/**
 * Whether a response is the one the declaration asks for.
 *
 * Origin and path are compared as parsed URLs rather than as strings, so
 * `https://tienda.mercadona.es.evil.test/api/auth/tokens/` and a query string
 * on the right path are each judged for what they are.
 */
export function matchesBrowserLoginResponse(
  spec: BrowserLoginSpec,
  response: { readonly method: string; readonly url: string; readonly status: number },
): boolean {
  if (response.method.toUpperCase() !== spec.capture.method) return false;
  if (response.status < 200 || response.status > 299) return false;
  let url: URL;
  try {
    url = new URL(response.url);
  } catch {
    return false;
  }
  return url.origin === new URL(spec.startUrl).origin && url.pathname === spec.capture.path;
}
