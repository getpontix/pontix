import {
  applyMapper,
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@conduit/core/adapter";
import { ADAPTER_ID, MAPPERS } from "./mappers.js";

export interface MercadonaToken {
  readonly access: string;
  /** Every data endpoint is scoped by it, so it travels with the token. */
  readonly customerId: string;
}

/**
 * A field the definition marks `required`, checked again here.
 *
 * Not redundant with `required: true`. That lives in `mappers.json`, which is
 * **data** — editable without a release, which is the whole point of it — and
 * the failure mode of trusting it is `String(null)`: a bearer token with the
 * literal value "null", sent to a real service on somebody's behalf. A mutation
 * proved that path was open: with `required` deleted from the definition, every
 * test still passed.
 */
function mustHave(value: unknown, describe: string, payload: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  throw upstreamChanged(ADAPTER_ID, describe, payload);
}

/**
 * Mercadona's lifecycle is the reactive one: the login response carries no
 * expiry and the service publishes no refresh endpoint, so `renew` is
 * deliberately absent. Core recovers a rejected token with a full login, and
 * gives up with `auth_required` if that login is rejected too.
 *
 * **Where the login's field names live.** In `mappers.json`, with every other
 * field name — not as candidate arrays here. This file used to carry two lists
 * and a hand-written reader for dotted paths, which meant the one response
 * nobody has ever confirmed for this connector was also the only one `conduit
 * capture` could not observe and drift could not report. The engine already
 * does candidates, nested containers and fallbacks, and it records which
 * candidate hit.
 *
 * `loginClient` must be an *unauthenticated* client. Handing it the session
 * that depends on this flow would make authentication recurse into itself.
 */
export function createAuthFlow(loginClient: HttpClient): AuthFlow<MercadonaToken> {
  return {
    async login(context: AdapterContext) {
      const payload = await loginClient.requestJson<unknown>("/auth/tokens/", {
        method: "POST",
        // A login only mints another token, so repeating it creates nothing in the account.
        safeToRepeat: true,
        body: {
          username: context.credentials["email"],
          password: context.credentials["password"],
        },
      });

      // Both fields are `required` in the definition, so a 200 without a usable
      // token throws `upstream_changed` from the engine — reporting the keys it
      // did receive and never a value. Wrong credentials arrive as a 401 and
      // become `auth_failed` instead, which is a different problem with a
      // different answer.
      const mapped = applyMapper(MAPPERS, "token", payload, ADAPTER_ID);

      return {
        token: {
          access: mustHave(mapped["access"], "The login response (access token)", payload),
          customerId: mustHave(mapped["customerId"], "The login response (customer id)", payload),
        },
      };
    },

    authorize: (token: MercadonaToken) => bearer(token.access),
  };
}
