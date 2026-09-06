import {
  bearer,
  upstreamChanged,
  type AdapterContext,
  type AuthFlow,
  type HttpClient,
} from "@conduit/core";
import { ADAPTER_ID } from "./schema.js";

export interface MercadonaToken {
  readonly access: string;
  /** Every data endpoint is scoped by it, so it travels with the token. */
  readonly customerId: string;
}

/** Reads a dotted path, so a nested envelope is one candidate like any other. */
function dig(payload: unknown, path: string): unknown {
  let cursor: unknown = payload;
  for (const segment of path.split(".")) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return typeof cursor === "string" || typeof cursor === "number" ? cursor : undefined;
}

function first(payload: unknown, paths: readonly string[]): string | undefined {
  for (const path of paths) {
    const value = dig(payload, path);
    if (value !== undefined && String(value).length > 0) return String(value);
  }
  return undefined;
}

// Taken from the login script that is known to work against this endpoint, not
// invented here: the response envelope was never pinned down, so it probes the
// documented variants in order.
const ACCESS_TOKEN_PATHS = [
  "access_token",
  "accessToken",
  "token",
  "data.access_token",
  "data.accessToken",
  "data.token",
] as const;

const CUSTOMER_ID_PATHS = [
  "customer_id",
  "customerId",
  "user.customer_id",
  "user.customerId",
  "customer.id",
  "data.customer_id",
  "data.customerId",
] as const;

/**
 * Mercadona's lifecycle is the reactive one: the login response carries no
 * expiry and the service publishes no refresh endpoint, so `renew` is
 * deliberately absent. Core recovers a rejected token with a full login, and
 * gives up with `auth_required` if that login is rejected too.
 *
 * `loginClient` must be an *unauthenticated* client. Handing it the session
 * that depends on this flow would make authentication recurse into itself.
 */
export function createAuthFlow(loginClient: HttpClient): AuthFlow<MercadonaToken> {
  return {
    async login(context: AdapterContext) {
      const payload = await loginClient.requestJson<unknown>("/auth/tokens/", {
        method: "POST",
        body: {
          username: context.credentials["email"],
          password: context.credentials["password"],
        },
      });

      const access = first(payload, ACCESS_TOKEN_PATHS);
      const customerId = first(payload, CUSTOMER_ID_PATHS);
      if (access === undefined || customerId === undefined) {
        // A 200 without a usable token is a shape problem, not a credential
        // problem — wrong credentials arrive as a 401 and become auth_failed.
        throw upstreamChanged(ADAPTER_ID, "The login response", payload);
      }

      return { token: { access, customerId } };
    },

    authorize: (token: MercadonaToken) => bearer(token.access),
  };
}
