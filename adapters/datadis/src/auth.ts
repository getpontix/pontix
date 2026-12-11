import {
  PontixError,
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

export const LOGIN_PATH = "/nikola-auth/tokens/login";

/**
 * A declared credential, or a refusal to go to the network without it.
 *
 * Unreachable through the paths this repository has (the runtime, `pontix
 * check` and `pontix capture` report a module with missing required fields as
 * unavailable first); it exists because an index read is typed
 * `string | undefined`, and posting an empty password to somebody's real login
 * is a worse answer than naming what is missing.
 */
function credential(context: AdapterContext, name: string): string {
  const value = context.credentials[name];
  if (value === undefined || value === "") {
    throw new PontixError("auth_required", `No "${name}" credential for ${ADAPTER_ID}.`, { adapterId: ADAPTER_ID });
  }
  return value;
}

/**
 * Datadis's sign-in: a form with the NIF as `username` and the password, whose
 * 200 answer is the bearer token as plain text.
 *
 * `client` must be unauthenticated (obtaining a token cannot need one) and
 * should not retry: a wrong password is posted once, not three times.
 *
 * **A wrong NIF or password is HTTP 500 "Bad credentials", not 401.** Only a 500
 * whose body says so is read as a refused login, because that is what latches
 * the session until somebody corrects the credentials. Any other 5xx is an
 * outage and stays `upstream_unavailable`, so the next call signs in again.
 *
 * **No `expiresAt`.** The token's lifetime is not published, so none is
 * invented; core recovers from a rejected request by signing in again.
 */
export function createAuthFlow(client: HttpClient): AuthFlow<string> {
  return {
    async login(context: AdapterContext) {
      let body: string;
      try {
        const response = await client.request(LOGIN_PATH, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            username: credential(context, "nif"),
            password: credential(context, "password"),
          }).toString(),
          // A sign-in only mints a token, so sending it again changes nothing.
          safeToRepeat: true,
        });
        body = await response.text();
      } catch (cause) {
        if (
          cause instanceof PontixError &&
          cause.upstreamStatus === 500 &&
          /bad credentials/i.test(cause.upstreamBody ?? "")
        ) {
          throw new PontixError("auth_failed", "Datadis refused the NIF or password (HTTP 500 \"Bad credentials\").", {
            adapterId: ADAPTER_ID,
            upstreamStatus: 500,
            cause,
          });
        }
        throw cause;
      }

      const token = body.trim().replace(/^"(.*)"$/, "$1");
      if (token === "" || /\s/.test(token) || token.startsWith("<")) {
        throw upstreamChanged(ADAPTER_ID, "The login response (a bearer token as plain text)", undefined);
      }
      return { token };
    },

    authorize: (token: string) => bearer(token),
  };
}
