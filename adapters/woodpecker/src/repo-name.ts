import { PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "./mappers.js";

/**
 * A repository is given as `owner/name`, and those two parts are the only text a
 * caller contributes to a request path, so they are held to what forges allow in
 * a name and nothing else. `.` and `..` fit the character set and are refused by
 * hand: a URL resolves them, and a path must never leave the one it was built for.
 */
const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

function isSegment(value: string | undefined): value is string {
  return value !== undefined && SEGMENT.test(value) && value !== "." && value !== "..";
}

/** `owner/name` as its two parts. Throws `invalid_input` for anything else. */
export function splitRepo(fullName: string): [string, string] {
  const parts = fullName.split("/");
  const [owner, name] = parts;
  if (parts.length !== 2 || !isSegment(owner) || !isSegment(name)) {
    throw new PontixError("invalid_input", "Give the repository as owner/name, for example acme/api.", { adapterId: ADAPTER_ID });
  }
  return [owner, name];
}

export const repoName = z
  .string()
  .refine((value) => {
    try {
      splitRepo(value);
      return true;
    } catch {
      return false;
    }
  }, "Use owner/name, for example acme/api")
  .describe("The repository as owner/name, for example acme/api (as woodpecker_list_repos names it)");
