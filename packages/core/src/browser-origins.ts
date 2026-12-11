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
