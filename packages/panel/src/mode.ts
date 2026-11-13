/**
 * Whether this panel gets a front door, decided before anything listens.
 *
 * Its own module because the entry point runs on import, so the one rule worth
 * testing — an open panel may only ever be reachable from the machine it runs
 * on — would otherwise only be reachable by spawning a process.
 */
export interface AuthMode {
  readonly openAccess: boolean;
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
  if (passphrase === "") {
    throw new Error(
      "Set PONTIX_PANEL_PASSPHRASE. The panel decides which connectors run, so it will not start " +
        "without a front door. For local work, PONTIX_PANEL_NO_AUTH=true serves it open on loopback only.",
    );
  }
  return { openAccess: false, passphrase };
}

/**
 * Whether the session cookie carries the `Secure` attribute.
 *
 * No default, on purpose. Falling back to `false` would silently choose the
 * insecure option for an operator whose TLS-proxy deployment still exports a
 * stale variable name, and nothing would warn them. The insecure choice has to
 * be stated: `false` is valid for loopback use, `true` behind TLS, and anything
 * else, including unset, refuses to start.
 */
export function resolveSecureCookies(raw: string | undefined): boolean {
  const value = raw?.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(
    "Set PONTIX_PANEL_SECURE_COOKIES to true behind a proxy that terminates TLS, or to false for " +
      `plain loopback use. It has no default, and ${
        value === undefined || value === "" ? "it is not set" : `"${value}" is not a recognised value`
      }.`,
  );
}
