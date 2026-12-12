import type { HumanCheckSpec } from "./adapter.js";
import type { CredentialSpec } from "./credentials.js";

/** A connector's `browserOrigins` declaration is unusable or unsafe to act on. */
export class BrowserOriginsDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserOriginsDeclarationError";
  }
}

/**
 * Whether the declared origins are consistent and safe to act on, before a
 * browser opens a page for the connector.
 *
 * What the declaration controls is which sites a real browser, running with the
 * operator's network position, may be sent to on a connector's behalf. So each
 * entry is a bare https origin: no path other than `/`, no query, no fragment,
 * no credentials. The list is not empty and holds no origin twice.
 */
export function validateBrowserOrigins(origins: readonly string[]): void {
  if (origins.length === 0) {
    throw new BrowserOriginsDeclarationError("browserOrigins is empty; list the https origins the connector opens, or leave it out.");
  }
  const seen = new Set<string>();
  for (const entry of origins) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new BrowserOriginsDeclarationError(`The browser origin "${entry}" is not a URL; it must be an https origin.`);
    }
    if (url.protocol !== "https:" || url.hostname === "") {
      throw new BrowserOriginsDeclarationError(`The browser origin "${entry}" must be https.`);
    }
    if (url.username !== "" || url.password !== "") {
      throw new BrowserOriginsDeclarationError("A browser origin must not carry credentials.");
    }
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || entry.includes("?") || entry.includes("#")) {
      throw new BrowserOriginsDeclarationError(`The browser origin "${entry}" must be an origin only: no path, query or fragment.`);
    }
    if (seen.has(url.origin)) {
      throw new BrowserOriginsDeclarationError(`The browser origin "${url.origin}" is declared twice.`);
    }
    seen.add(url.origin);
  }
}

/**
 * Whether `url` is on one of the declared origins. Compared as parsed origins,
 * so `https://www.example.test.evil.test/` and `http://www.example.test/` are
 * each judged for what they are. A string that is not a URL is not allowed.
 */
export function isAllowedBrowserOrigin(origins: readonly string[], url: string): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol !== "https:" || target.username !== "" || target.password !== "") return false;
  return origins.some((entry) => {
    try {
      return new URL(entry).origin === target.origin;
    } catch {
      return false;
    }
  });
}

/**
 * What a `BrowserPage.fetch` target is: `"path"` for a same-origin path,
 * `"absolute"` for an absolute https URL on a declared origin, and nothing when
 * it is neither (so the caller refuses it). Nothing undeclared resolves.
 */
export function resolveBrowserFetchTarget(origins: readonly string[], target: string): "path" | "absolute" | undefined {
  if (isSameOriginPath(target)) return "path";
  if (/[\u0000-\u001f\\]/.test(target)) return undefined;
  return isAllowedBrowserOrigin(origins, target) ? "absolute" : undefined;
}

/**
 * Whether `path` is a same-origin path: one `/` first, so it cannot be an
 * absolute URL, a protocol-relative `//host`, or a backslash variant a browser
 * would read as one.
 */
export function isSameOriginPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") && !/[\u0000-\u001f]/.test(path);
}

/**
 * The declared origins from a value that crossed a process boundary, or nothing
 * when it is absent or not a valid declaration: another process's output is not
 * trusted, so a bad one is dropped rather than thrown.
 */
export function readBrowserOrigins(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) return undefined;
  try {
    validateBrowserOrigins(value as string[]);
  } catch {
    return undefined;
  }
  return value as string[];
}

/** A connector's `humanCheck` declaration is unusable or unsafe to act on. */
export class HumanCheckDeclarationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HumanCheckDeclarationError";
  }
}

/**
 * Whether a `humanCheck` declaration is safe to act on: `url` is an https URL
 * without credentials, on one of the connector's declared `browserOrigins` (so
 * a connector cannot send the owner to a site it never declared), and `cookie`
 * is a plain cookie-name token.
 *
 * `declared` (the adapter's own `credentials` and `browserLogin`) is required, so
 * the rule can never be skipped by leaving it out: a connector that also has
 * credentials or a browser sign-in is refused. A
 * connector with a `humanCheck` runs in the browser's one shared default
 * context, so two accounts of it could not keep their cookies apart. A check
 * belongs to a connector that is the same for everyone.
 */
export function validateHumanCheck(
  spec: HumanCheckSpec,
  browserOrigins: readonly string[] | undefined,
  declared: { readonly credentials?: { readonly fields: readonly unknown[] }; readonly browserLogin?: unknown },
): void {
  if ((declared.credentials?.fields.length ?? 0) > 0 || declared.browserLogin !== undefined) {
    throw new HumanCheckDeclarationError(
      "A connector with a humanCheck cannot also declare credentials or a browserLogin: it runs in the browser's shared default context, which cannot keep one account's cookies apart from another's.",
    );
  }
  if (browserOrigins === undefined) {
    throw new HumanCheckDeclarationError("humanCheck needs browserOrigins: the check is passed in the Pontix browser, on a declared origin.");
  }
  let url: URL;
  try {
    url = new URL(spec.url);
  } catch {
    throw new HumanCheckDeclarationError(`The humanCheck url "${spec.url}" is not a URL; it must be https.`);
  }
  if (url.protocol !== "https:" || url.hostname === "") {
    throw new HumanCheckDeclarationError("The humanCheck url must be https.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new HumanCheckDeclarationError("The humanCheck url must not carry credentials.");
  }
  if (!isAllowedBrowserOrigin(browserOrigins, spec.url)) {
    throw new HumanCheckDeclarationError(`The origin of the humanCheck url (${url.origin}) is not one of the declared browserOrigins.`);
  }
  if (typeof spec.cookie !== "string" || !/^[A-Za-z0-9_\-.]+$/.test(spec.cookie)) {
    throw new HumanCheckDeclarationError("The humanCheck cookie must be a cookie name: letters, digits and _ - . only.");
  }
}

/**
 * The `humanCheck` declaration from a value that crossed a process boundary, or
 * nothing when it is absent or not valid for `browserOrigins`: another
 * process's output is not trusted, so a bad one is dropped rather than thrown.
 */
export function readHumanCheck(
  value: unknown,
  browserOrigins: readonly string[] | undefined,
  declared: { readonly credentials?: { readonly fields: readonly unknown[] }; readonly browserLogin?: unknown },
): HumanCheckSpec | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { url, cookie } = value as { url?: unknown; cookie?: unknown };
  if (typeof url !== "string" || typeof cookie !== "string") return undefined;
  const spec: HumanCheckSpec = { url, cookie };
  try {
    validateHumanCheck(spec, browserOrigins, declared);
  } catch {
    return undefined;
  }
  return spec;
}
