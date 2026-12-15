import type { BrowserLoginSpec } from "./adapter.js";
import type { CredentialSpec } from "./credentials.js";
import { normalizeServerUrl, serverPath, serverUrlField, serverUrlFor, validateServerUrlField } from "./server-url.js";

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
  validateServerUrlField(credentials);
  const { method, path, field, into } = spec.capture;
  const body = spec.capture.body ?? "json";

  if (typeof spec.startUrl === "string") {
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
  } else {
    // The address is the person's, so there is nothing to check yet but that it
    // can be asked for and that the paths cannot leave the server's own area.
    if (spec.startUrl.from !== "serverUrl") {
      throw new BrowserLoginDeclarationError('A relative start URL must be `{ from: "serverUrl", path }`.');
    }
    if (serverUrlField(credentials) === undefined) {
      throw new BrowserLoginDeclarationError(
        'The start URL is relative to the server URL, but no credential field has `kind: "serverUrl"`.',
      );
    }
    for (const [label, candidate] of [["start URL", spec.startUrl.path], ["capture", path]] as const) {
      try {
        serverPath("https://server.invalid/", candidate);
      } catch {
        throw new BrowserLoginDeclarationError(
          `The ${label} path must start with a single /, carry no query, fragment, dot segment or encoded slash, and stay on the server.`,
        );
      }
    }
  }

  if (!METHODS.has(method)) {
    throw new BrowserLoginDeclarationError(`The capture method must be one of ${[...METHODS].join(", ")}, uppercase.`);
  }
  if (!path.startsWith("/") || path.startsWith("//") || /[?#]/.test(path)) {
    throw new BrowserLoginDeclarationError("The capture path must start with a single / and carry no query or fragment.");
  }
  if (body !== "json" && body !== "text") {
    throw new BrowserLoginDeclarationError('The capture body must be "json" or "text".');
  }
  if (body === "json" && (field === undefined || field === "")) {
    throw new BrowserLoginDeclarationError("The capture field is empty; name the response field to keep.");
  }
  if (body === "text" && field !== undefined) {
    throw new BrowserLoginDeclarationError('A capture with body "text" keeps the whole body, so it takes no field.');
  }
  if (!credentials.fields.some((candidate) => candidate.name === into)) {
    throw new BrowserLoginDeclarationError(`The capture target "${into}" is not a declared credential field.`);
  }
  if (serverUrlField(credentials)?.name === into) {
    throw new BrowserLoginDeclarationError("The capture target cannot be the server URL field.");
  }
}

/** A `BrowserLoginSpec` with every address made concrete and every default filled in: what a browser can act on. */
export type ConcreteBrowserLogin = BrowserLoginSpec & {
  readonly startUrl: string;
  readonly capture: BrowserLoginSpec["capture"] & { readonly body: "json" | "text" };
};

/**
 * The declaration with its addresses resolved against the person's server URL,
 * ready for a browser. Validates first, so what comes back is safe to act on.
 *
 * `serverUrl` is the raw value (it is normalised here); it is required exactly
 * when the declaration is relative to it.
 *
 * @throws `BrowserLoginDeclarationError` for a bad declaration, `ServerUrlError` for a bad address.
 */
export function resolveBrowserLogin(
  spec: BrowserLoginSpec,
  credentials: CredentialSpec,
  serverUrl?: string,
): ConcreteBrowserLogin {
  validateBrowserLoginSpec(spec, credentials);
  const body = spec.capture.body ?? "json";
  if (typeof spec.startUrl === "string") {
    return { ...spec, startUrl: spec.startUrl, capture: { ...spec.capture, body } };
  }
  if (serverUrl === undefined) {
    throw new BrowserLoginDeclarationError("The sign-in needs the server URL, and none was given.");
  }
  const base = normalizeServerUrl(serverUrl);
  return {
    ...spec,
    startUrl: serverUrlFor(base, spec.startUrl.path),
    capture: { ...spec.capture, body, path: serverPath(base, spec.capture.path) },
  };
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
  // Only a resolved declaration can be matched: a relative start URL has no origin yet.
  if (typeof spec.startUrl !== "string") return false;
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

/** The longest value kept from a text body. A token is a few hundred characters; this is generous. */
const MAX_TEXT_LENGTH = 2048;

/** What reading the captured response came to. A failure's message never contains the body. */
export type CapturedValue = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly message: string };

/**
 * The value to keep from the one matching response, or why there is none.
 *
 * A `"json"` capture reads one top-level string field and nothing else. A
 * `"text"` capture keeps the whole body, which is why it is strict: a service
 * that is down, redirecting or being replaced by a proxy answers 2xx with an
 * HTML page, and storing that as a credential would be worse than failing.
 */
export function readCapturedValue(
  spec: { readonly capture: Pick<ConcreteBrowserLogin["capture"], "body" | "field"> },
  response: { readonly body: string; readonly contentType: string | undefined },
): CapturedValue {
  if (spec.capture.body === "text") return readTextBody(response.body, response.contentType);
  const field = spec.capture.field ?? "";
  const value = readJsonField(response.body, field);
  return value === undefined
    ? {
        ok: false,
        message: `The sign-in answered, but its response had no "${field}" field, so nothing was stored. The service may have changed.`,
      }
    : { ok: true, value };
}

function readTextBody(body: string, contentType: string | undefined): CapturedValue {
  const refused = (reason: string): CapturedValue => ({
    ok: false,
    message: `The sign-in answered, but its response is not a plain-text token (${reason}), so nothing was stored. The service may have changed.`,
  });
  const mediaType = (contentType ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "text/plain") return refused("wrong content type");
  const value = body.replace(/\r?\n$/, "");
  if (value === "") return refused("empty");
  if (value.length > MAX_TEXT_LENGTH) return refused("too long");
  if (/[<>]/.test(value)) return refused("looks like HTML");
  // Visible ASCII only: no whitespace (so one line, no padding), no control
  // characters. A token never needs more.
  if (!/^[\x21-\x7e]+$/.test(value)) return refused("not a single line of visible characters");
  return { ok: true, value };
}

/** A top-level string field of a JSON object body; anything else is nothing. */
function readJsonField(body: string, field: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  if (!Object.hasOwn(parsed, field)) return undefined;
  const value = (parsed as Record<string, unknown>)[field];
  return typeof value === "string" && value !== "" ? value : undefined;
}
