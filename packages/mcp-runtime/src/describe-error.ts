import { PontixError } from "@pontix/core";

/**
 * Errors are surfaced to the model as text, so they must be actionable and
 * must never leak credentials or raw upstream payloads.
 */
export function describeError(error: unknown): string {
  if (error instanceof PontixError) {
    return `[${error.code}] ${error.message}`;
  }
  return "[internal_error] The adapter failed unexpectedly. Check the server logs.";
}
