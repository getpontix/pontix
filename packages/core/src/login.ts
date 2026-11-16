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
  /** The connector's declared, fixed custom-scheme redirect. */
  readonly redirectUri: string;
  readonly capture: LoginCapture;
  readonly pending?: PendingAuthorizations;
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
 * Only for connectors that declare a custom-scheme `redirectUri`: the panel's
 * HTTP callback path never goes through here. The state is checked before the
 * code is exchanged, so a redirect this login did not start never reaches the
 * token endpoint.
 */
export async function performLogin(deps: LoginDeps): Promise<{ refreshToken: string }> {
  const { spec, clientId, clientSecret, redirectUri, capture } = deps;
  validateOAuthSpec(spec);
  checkEndpoints(spec);

  if (spec.redirectUri === undefined) {
    throw new OAuthDeclarationError(
      "This connector declares no custom-scheme redirectUri, so a browser login cannot capture its sign-in.",
    );
  }
  if (redirectUri !== spec.redirectUri) {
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
