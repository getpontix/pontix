import { LEGACY_ACCOUNT, isAccountName, type ThirdPartyConsent } from "@pontix/core";

/**
 * What the rules for serving a tool read from the operator's choices.
 *
 * Only these three, and read from the object each time rather than copied: the
 * consent changes while the server runs (the server exposes it through a getter),
 * so a copy taken at start would go on serving what was withdrawn. `ServeOptions`
 * carries these fields with the same types, so it is passed as it is.
 */
export interface PermissionOptions {
  readonly allowWrites?: boolean | readonly string[] | undefined;
  readonly allowThirdPartyData?: boolean | undefined;
  readonly thirdPartyConsent?: ThirdPartyConsent | undefined;
}

/** Where a tool lives, which is what a write grant is matched against. */
export interface ToolOrigin {
  readonly moduleId: string;
  /** The name a client sees, `<moduleId>_<tool>`. */
  readonly qualifiedName: string;
  /** The adapter's own name for the tool, which consent is stored under. */
  readonly toolName: string;
}

/**
 * Why a tool is not served. Each case is something the operator can act on, and
 * the two write cases ask for different action: in one they never opened writes,
 * in the other they opened some and this tool is not among them.
 */
export type Refusal =
  | { readonly gate: "writes"; readonly granted: "nothing" | "other" }
  | { readonly gate: "third_party_data"; readonly returns: readonly string[] };

/**
 * The one place the rules for serving a tool are written.
 *
 * Registering a tool, reporting which tools are served and logging why one is
 * missing all ask this, and none of them may keep a copy of the rule: a status
 * that disagreed with what is actually served would be worse than no status,
 * and an inline copy of this check is how that happens.
 */
export function refusal(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: PermissionOptions,
): Refusal | undefined {
  if (!tool.readOnly && !writeGranted(origin, options.allowWrites)) {
    const named = Array.isArray(options.allowWrites) && options.allowWrites.length > 0;
    return { gate: "writes", granted: named ? "other" : "nothing" };
  }
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true && !consented(tool, origin, options)) {
    return { gate: "third_party_data", returns: tool.thirdPartyData };
  }
  return undefined;
}

/** Every kind the tool declares now is among those the operator agreed to for it. */
function consented(
  tool: { readonly name?: string; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: PermissionOptions,
): boolean {
  const kinds = options.thirdPartyConsent?.[origin.moduleId]?.[origin.toolName];
  if (kinds === undefined || tool.thirdPartyData === undefined) return false;
  return tool.thirdPartyData.every((kind) => kinds.includes(kind));
}

/**
 * Whether a tool may be registered at all, given what the operator allowed.
 *
 * A reading of `refusal`: same answer, without the reason.
 */
export function registrable(
  tool: { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] },
  origin: ToolOrigin,
  options: PermissionOptions,
): boolean {
  return refusal(tool, origin, options) === undefined;
}

/**
 * One `--allow-writes` entry: what it opens, and for which account.
 *
 * `undefined` when the account part is not an account name or the target is
 * empty (`:work`), so a malformed entry grants nothing rather than something
 * wider than it says. A trailing colon (`wallapop:`) fails as an empty account.
 */
export function parseWriteGrant(grant: string): { readonly target: string; readonly account?: string } | undefined {
  const colon = grant.indexOf(":");
  if (colon === -1) return { target: grant };
  const account = grant.slice(colon + 1);
  const target = grant.slice(0, colon);
  return target !== "" && isAccountName(account) ? { target, account } : undefined;
}

function writeGranted(origin: ToolOrigin, allowWrites: PermissionOptions["allowWrites"]): boolean {
  return matchingGrants(origin, allowWrites) !== "none";
}

/**
 * Whether this account may use a write tool the registration already let in.
 *
 * Registration asks only whether any grant matches the tool; this asks about
 * the account the call is for, which is only known at call time.
 */
export function writeGrantedFor(
  origin: ToolOrigin,
  /** The account slot the call runs on: the empty string is the primary account. */
  slot: string,
  allowWrites: PermissionOptions["allowWrites"],
  /** What the primary was called when the server started, which is what a grant's name meant. */
  boundPrimary: string,
  /** Whether `default` meant the primary when the server started, as it did before the primary was `principal`. */
  legacyPrimary = false,
): boolean {
  const matched = matchingGrants(origin, allowWrites);
  if (matched === "all") return true;
  if (matched === "none") return false;
  // Grants are bound to slots, not to names: `wallapop:maria` meant the slot
  // that was called maria when the server started. Naming the primary `maria`
  // later makes the primary a different thing called maria, not that slot.
  return matched.some((name) => (name === boundPrimary || (legacyPrimary && name === LEGACY_ACCOUNT) ? "" : name) === slot);
}

/** `all` for every account, otherwise the accounts the matching grants name. */
function matchingGrants(origin: ToolOrigin, allowWrites: PermissionOptions["allowWrites"]): "all" | "none" | string[] {
  if (allowWrites === true) return "all";
  if (allowWrites === undefined || allowWrites === false) return "none";
  const accounts: string[] = [];
  let any = false;
  for (const grant of allowWrites) {
    const parsed = parseWriteGrant(grant);
    // Exact match on either name. A prefix would let `mercadona_add` open
    // whatever tool happens to start with it, and that is how a grant ends up
    // wider than what was typed.
    if (parsed === undefined || (parsed.target !== origin.moduleId && parsed.target !== origin.qualifiedName)) continue;
    if (parsed.account === undefined) return "all";
    any = true;
    accounts.push(parsed.account);
  }
  return any ? accounts : "none";
}

