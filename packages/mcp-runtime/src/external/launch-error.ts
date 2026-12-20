export type McpLaunchErrorKind = "missing_secret" | "reserved_env" | "invalid_header" | "sign_in_required" | "store_unwritable";

/**
 * Thrown when a server cannot be launched or connected for a reason retrying
 * will not fix. The message names the key, never a value. It is not a
 * `PontixError`, so the supervisor does not retry it with backoff: the server
 * stays unavailable, with `kind` as the code, until something it waits for
 * changes (a secret saved, a sign-in finished in the panel).
 */
export class McpLaunchError extends Error {
  constructor(
    readonly kind: McpLaunchErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "McpLaunchError";
  }
}
