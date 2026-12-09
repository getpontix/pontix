import type { OAuthSpec } from "./adapter.js";
import {
  OAuthDeclarationError,
  PendingAuthorizations,
  authorizationUrl,
  checkEndpoints,
  exchangeCode,
  validateOAuthSpec,
} from "./oauth.js";

/**
 * Opens the authorize URL, lets a person sign in, and returns the `code` and
 * `state` parsed from the provider's redirect to `redirectUri`.
 *
 * The browser lives behind this seam, so the orchestration below is pure and
 * testable and nothing here depends on a browser being installed.
 */
export type LoginCapture = (
  authorizationUrl: string,
  redirectUri: string,
) => Promise<{ code: string; state: string }>;

export interface LoginDeps {
  readonly spec: OAuthSpec;
  readonly clientId: string;
  /**
   * The client secret, when the connector declares one. A custom-scheme app
   * client is usually public and has none, but a provider is free to issue one,
   * so it is passed through rather than assumed absent.
   */
  readonly clientSecret?: string | undefined;
  /**
   * The connector's declared, fixed custom-scheme redirect or, for a connector
   * that declares none, a loopback redirect (`loopbackRedirectUri`).
   */
  readonly redirectUri: string;
  readonly capture: LoginCapture;
  readonly pending?: PendingAuthorizations;
}

/** The path every loopback redirect uses; the same one the panel's callback serves. */
/** The path a loopback redirect lands on; the CLI's listener serves only this one. */
export const LOOPBACK_CALLBACK_PATH = "/oauth/callback";
const LOOPBACK_REDIRECT = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/oauth\/callback$/;

/**
 * The redirect URI of a loopback sign-in (RFC 8252 section 7.3): the IP literal,
 * not `localhost`, so nothing but this machine's loopback interface can answer.
 */
export function loopbackRedirectUri(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new OAuthDeclarationError("A loopback redirect needs a port between 1 and 65535.");
  }
  return `http://127.0.0.1:${port}${LOOPBACK_CALLBACK_PATH}`;
}

/** Whether `uri` is exactly what `loopbackRedirectUri` builds: no other host, path, query or fragment. */
export function isLoopbackRedirect(uri: string): boolean {
  const port = LOOPBACK_REDIRECT.exec(uri)?.[1];
  return port !== undefined && Number(port) <= 65535;
}

/** The state that came back is not one this login started, or was already used. */
export class LoginStateError extends Error {
  constructor() {
    super("The sign-in came back with a state this login did not start, or one already used. Nothing was exchanged.");
    this.name = "LoginStateError";
  }
}

/**
 * Drives one browser sign-in to a refresh token.
 *
 * For connectors that declare a custom-scheme `redirectUri`, which must be the
 * one used, and for connectors that declare none, which sign in through a
 * loopback redirect. The panel's HTTP callback path never goes through here. The state is checked before the
 * code is exchanged, so a redirect this login did not start never reaches the
 * token endpoint.
 */
export async function performLogin(deps: LoginDeps): Promise<{ refreshToken: string }> {
  const { spec, clientId, clientSecret, redirectUri, capture } = deps;
  validateOAuthSpec(spec);
  checkEndpoints(spec);

  if (spec.redirectUri === undefined) {
    // The loopback allowance is only for a connector that declares no redirect;
    // one that does declare one keeps the exact-match rule below.
    if (!isLoopbackRedirect(redirectUri)) {
      throw new OAuthDeclarationError(
        `This connector declares no redirectUri, so only a loopback redirect (http://127.0.0.1:<port>${LOOPBACK_CALLBACK_PATH}) can capture its sign-in.`,
      );
    }
  } else if (redirectUri !== spec.redirectUri) {
    throw new OAuthDeclarationError("The redirect URI given does not match the one the connector declares.");
  }

  const pending = deps.pending ?? new PendingAuthorizations();
  const { state, challenge } = pending.begin("login");
  const url = authorizationUrl(spec, { clientId, redirectUri, state, challenge });

  const result = await capture(url, redirectUri);

  const redeemed = pending.redeem(result.state);
  if (redeemed === undefined) throw new LoginStateError();

  return await exchangeCode(spec, {
    clientId,
    clientSecret,
    code: result.code,
    verifier: redeemed.verifier,
    redirectUri,
  });
}
