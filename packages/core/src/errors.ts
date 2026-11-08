/**
 * Error taxonomy shared by every adapter.
 *
 * Adapters talk to undocumented, unstable endpoints. Callers need to tell
 * "your credentials are wrong" apart from "the upstream shape changed"
 * apart from "you are going too fast" — those demand different reactions.
 */
export type ConduitErrorCode =
  | "auth_required"
  | "auth_failed"
  | "rate_limited"
  | "upstream_unavailable"
  | "upstream_changed"
  | "not_supported"
  | "invalid_input";

export class ConduitError extends Error {
  readonly code: ConduitErrorCode;
  readonly adapterId: string | undefined;
  readonly retryAfterMs: number | undefined;
  /**
   * The HTTP status the upstream answered with, when it answered. The code
   * folds every non-retryable status into `upstream_unavailable`, so this is
   * the only place an adapter can tell a 400 from a 404 without reading prose.
   */
  readonly upstreamStatus: number | undefined;

  constructor(
    code: ConduitErrorCode,
    message: string,
    options: {
      adapterId?: string;
      retryAfterMs?: number;
      upstreamStatus?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ConduitError";
    this.code = code;
    this.adapterId = options.adapterId;
    this.retryAfterMs = options.retryAfterMs;
    this.upstreamStatus = options.upstreamStatus;
  }
}

/** Thrown when the upstream response no longer matches what the adapter expects. */
export class UpstreamChangedError extends ConduitError {
  constructor(message: string, options: { adapterId?: string; cause?: unknown } = {}) {
    super("upstream_changed", message, options);
    this.name = "UpstreamChangedError";
  }
}
