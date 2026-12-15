/**
 * Whether this panel gets a front door, decided before anything listens.
 *
 * Its own module because the entry point runs on import, so the one rule worth
 * testing — an open panel may only ever be reachable from the machine it runs
 * on — would otherwise only be reachable by spawning a process.
 */
export interface AuthMode {
  readonly openAccess: boolean;
  /** Present only when the environment sets one. Absent means the owner account is the front door. */
  readonly passphrase?: string;
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

export function resolveAuthMode(input: {
  readonly host: string;
  readonly noAuth: boolean;
  readonly passphrase: string | undefined;
  /**
   * Whether this panel can write credentials.
   *
   * True when it holds the store's key. The condition is the **capability**,
   * not whether a store happens to exist yet: a panel that could create one on
   * the first save is a panel that can hold credentials.
   */
  readonly canWriteCredentials?: boolean;
}): AuthMode {
  if (input.noAuth && input.canWriteCredentials === true) {
    // Not even on loopback. Serving open was acceptable precisely because the
    // panel held nothing worth taking; a panel that can write somebody's
    // supermarket password has no version of that argument left, and anything
    // on this machine could reach it.
    throw new Error(
      "PONTIX_PANEL_NO_AUTH cannot be used together with PONTIX_SECRET_KEY. A panel that can " +
        "write credentials needs a passphrase — unset one or the other.",
    );
  }

  if (input.noAuth) {
    // The hard rule. An open panel decides which connectors run and reports
    // which credentials are set, so it may not be reachable from anywhere but
    // this machine. Refusing here is what stops a convenience meant for a
    // rebuild loop from quietly becoming the homelab configuration.
    if (!isLoopback(input.host)) {
      throw new Error(
        `PONTIX_PANEL_NO_AUTH only works bound to loopback, and this panel is bound to ${input.host}. ` +
          "Unset it and give the panel a passphrase, or bind it to 127.0.0.1.",
      );
    }
    return { openAccess: true };
  }

  const passphrase = input.passphrase?.trim() ?? "";
  // No passphrase is no longer a mistake: it is a first run, and the owner
  // account (set up from the page with a code from the log) is the front door.
  // The panel still never serves open: until the account exists every route but
  // the page and the setup call answers 401.
  return passphrase === "" ? { openAccess: false } : { openAccess: false, passphrase };
}

export interface SecureCookies {
  readonly secure: boolean;
  /** Set when the value was a guess the operator should hear about, once, at start. */
  readonly notice?: string;
}

/**
 * Whether the session cookie carries the `Secure` attribute.
 *
 * An explicit `true` or `false` is taken as stated, and anything else that is
 * set still refuses to start: a typo must not silently pick a side. Unset used
 * to refuse too, which stopped a first run before any screen. Now it follows
 * the public URL when there is one (https means Secure). With none the panel
 * cannot know, so it picks `false` and says so: marking the cookie Secure over
 * plain http makes sign-in fail with no explanation, and the unmarked cookie is
 * the one that can be fixed by a line in the log.
 */
export function resolveSecureCookies(raw: string | undefined, publicUrl?: string): SecureCookies {
  const value = raw?.trim();
  if (value === "true") return { secure: true };
  if (value === "false") return { secure: false };
  if (value !== undefined && value !== "") {
    throw new Error(
      `PONTIX_PANEL_SECURE_COOKIES must be true or false, and "${value}" is not a recognised value. ` +
        "Set it to true behind a proxy that terminates TLS, or false for plain http, or leave it unset.",
    );
  }
  if (publicUrl !== undefined) return { secure: publicUrl.toLowerCase().startsWith("https://") };
  return {
    secure: false,
    notice:
      "The session cookie is not marked Secure, because PONTIX_PANEL_PUBLIC_URL is not set. " +
      "Behind HTTPS, set PONTIX_PANEL_PUBLIC_URL to the https address (or PONTIX_PANEL_SECURE_COOKIES=true).",
  };
}
