import type { PontixErrorCode } from "@pontix/core";
import type { FailureReason, ToolFailure } from "../engine/index.js";

/**
 * How a failed call is told over HTTP, in one place.
 *
 * The code says what went wrong; a reason, when the engine gives one, says it was
 * the operator's rules, the token's scope or a wrong name rather than the tool's
 * own failure, and decides the status first. Both tables are typed over every
 * member of their union, so a new code or reason does not compile until it has a
 * status here.
 */
export const STATUS_BY_CODE: Readonly<Record<PontixErrorCode | "internal_error", number>> = {
  invalid_input: 400,
  // A connector that says it cannot do this. The operator's refusals have a reason and are 403.
  not_supported: 501,
  auth_required: 409,
  human_check_required: 409,
  rate_limited: 429,
  // The upstream answered and it is not usable, or the credentials it was given were refused.
  auth_failed: 502,
  upstream_changed: 502,
  // Sent once and not repeated: whether the upstream acted is not known.
  outcome_unknown: 502,
  upstream_unavailable: 503,
  internal_error: 500,
};

export const STATUS_BY_REASON: Readonly<Record<FailureReason, number>> = {
  blocked: 403,
  writes: 403,
  third_party_data: 403,
  needs_consent: 403,
  token_scope: 403,
  unknown_account: 400,
  unknown_tool: 404,
};

/** Codes of the HTTP layer itself, beside the engine's. */
export type ApiErrorCode =
  | ToolFailure["error"]["code"]
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "method_not_allowed"
  | "bad_request"
  | "payload_too_large"
  | "unsupported_media_type";

export function statusOf(failure: ToolFailure): number {
  return failure.reason === undefined ? STATUS_BY_CODE[failure.error.code] : STATUS_BY_REASON[failure.reason];
}

export interface ApiErrorBody {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly reason?: FailureReason;
    readonly retryAfterMs?: number;
  };
}

const NOT_RETRY =
  " Do not send it again: the request may have been carried out. Check the state of the service first.";

/** The failure as the body of an error response. */
export function errorBody(failure: ToolFailure): ApiErrorBody {
  const { code, retryAfterMs } = failure.error;
  // The engine's text leads with `[code]`, which a client reads from the field.
  const text = failure.message.replace(/^\[[a-z_]+\] /, "");
  return {
    error: {
      code,
      message: code === "outcome_unknown" ? `${text}${NOT_RETRY}` : text,
      ...(failure.reason === undefined ? {} : { reason: failure.reason }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    },
  };
}

/** A failure of the HTTP layer, with no tool behind it. */
export function plainError(code: ApiErrorCode, message: string): ApiErrorBody {
  return { error: { code, message } };
}
