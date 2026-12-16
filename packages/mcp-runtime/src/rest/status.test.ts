import type { PontixErrorCode } from "@pontix/core";
import { describe, expect, it } from "vitest";
import type { FailureReason, ToolFailure } from "../engine/index.js";
import { STATUS_BY_CODE, STATUS_BY_REASON, errorBody, statusOf } from "./status.js";

// A record over the whole union: adding a code or a reason breaks this file's
// compilation until the test below has been told about it too.
const CODES: Record<PontixErrorCode | "internal_error", true> = {
  auth_required: true,
  auth_failed: true,
  rate_limited: true,
  upstream_unavailable: true,
  outcome_unknown: true,
  upstream_changed: true,
  not_supported: true,
  invalid_input: true,
  human_check_required: true,
  internal_error: true,
};
const REASONS: Record<FailureReason, true> = {
  blocked: true,
  writes: true,
  third_party_data: true,
  needs_consent: true,
  token_scope: true,
  unknown_account: true,
  unknown_tool: true,
};

const failure = (code: ToolFailure["error"]["code"], reason?: FailureReason): ToolFailure => ({
  ok: false,
  error: { code },
  message: `[${code}] text`,
  ...(reason === undefined ? {} : { reason }),
});

describe("the status of a failure", () => {
  const EXPECTED: Record<string, number> = {
    invalid_input: 400,
    not_supported: 501,
    auth_required: 409,
    human_check_required: 409,
    rate_limited: 429,
    auth_failed: 502,
    upstream_changed: 502,
    outcome_unknown: 502,
    upstream_unavailable: 503,
    internal_error: 500,
  };

  it.each(Object.keys(CODES))("has a status for the code %s", (code) => {
    expect(statusOf(failure(code as keyof typeof CODES))).toBe(EXPECTED[code]);
    expect(Object.keys(STATUS_BY_CODE).sort()).toEqual(Object.keys(CODES).sort());
  });

  it.each(Object.keys(REASONS))("has a status for the reason %s, over the code's", (reason) => {
    const status = statusOf(failure("not_supported", reason as FailureReason));
    expect(status).toBe(STATUS_BY_REASON[reason as FailureReason]);
    expect(Object.keys(STATUS_BY_REASON).sort()).toEqual(Object.keys(REASONS).sort());
  });

  it("makes every refusal of the operator's or the token's a 403", () => {
    for (const reason of ["blocked", "writes", "third_party_data", "needs_consent", "token_scope"] as const) {
      expect(statusOf(failure("not_supported", reason))).toBe(403);
    }
  });

  it("leaves the code's reason out of the body unless there is one, and drops the bracketed prefix", () => {
    expect(errorBody(failure("auth_required")).error).toEqual({ code: "auth_required", message: "text" });
    expect(errorBody(failure("not_supported", "writes")).error).toEqual({ code: "not_supported", message: "text", reason: "writes" });
  });

  it("says not to retry an outcome that is not known", () => {
    expect(errorBody(failure("outcome_unknown")).error.message).toMatch(/Do not send it again/);
  });

  it("carries the wait a rate limit asked for", () => {
    const limited: ToolFailure = { ...failure("rate_limited"), error: { code: "rate_limited", retryAfterMs: 1500 } };
    expect(errorBody(limited).error.retryAfterMs).toBe(1500);
  });
});
