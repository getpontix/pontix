import {
  denied,
  grantedBy,
  matchingGrants,
  writeGrantedFor,
  type ConnectorPermissions,
  type PermissionPolicy,
  type ThirdPartyConsent,
} from "@pontix/core";

// The matching lives in core, where the control panel reads the same code.
export { parseWriteGrant, writeGrantedFor } from "@pontix/core";

/**
 * What the rules for serving a tool read from the operator's choices.
 *
 * Read from the object each time rather than copied: the consent and the
 * permissions change while the server runs (the server exposes them through
 * getters), so a copy taken at start would go on serving what was withdrawn.
 * `ServeOptions` carries these fields with the same types, so it is passed as it is.
 */
export interface PermissionOptions {
  readonly allowWrites?: boolean | readonly string[] | undefined;
  readonly allowThirdPartyData?: boolean | undefined;
  readonly thirdPartyConsent?: ThirdPartyConsent | undefined;
  /** The control panel's per-connector rules. Absent means none: the flags and consent alone decide. */
  readonly permissions?: PermissionPolicy | undefined;
}

/**
 * The account a call runs on, known only at call time.
 *
 * The slot is what rules are bound to: the empty string is the primary account
 * whatever it is called, any other value is a non-primary account's name.
 */
export interface CallingAccount {
  readonly slot: string;
  /** What the primary is called now. A deny rule written with it still reaches the primary. */
  readonly primaryName: string;
  /** What the primary was called when the server started, which is what a `--allow-writes` name meant. */
  readonly boundPrimary: string;
  /** Whether `default` meant the primary when the server started. */
  readonly legacyPrimary: boolean;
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
  /**
   * The control panel's rules block it, which nothing else overrides. `rule` is
   * the operator's explicit no; `unreadable` is the rules for this connector
   * not being readable (or the file not being), so it is blocked until they are.
   */
  | { readonly gate: "denied"; readonly reason: "rule" | "unreadable" }
  /**
   * `nothing` and `other` are for listing, when no account is known; `account`
   * is for a call: some grant opens this tool, but not for the account it runs on.
   */
  | { readonly gate: "writes"; readonly granted: "nothing" | "other" | "account" }
  | { readonly gate: "third_party_data"; readonly returns: readonly string[] };

type ToolShape = { readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] };

/**
 * The one place the rules for serving a tool are written.
 *
 * Registering a tool, reporting which tools are served, logging why one is
 * missing and deciding a call all ask this, and none of them may keep a copy of
 * the rule: a status that disagreed with what is actually served would be worse
 * than no status, and an inline copy of this check is how that happens.
 *
 * The order is the precedence: a deny, then writes (the `--allow-writes` flag or
 * a panel grant), then third-party consent. A deny wins over every grant.
 *
 * `calling` is absent when listing, because no account is known yet: then only
 * what holds for every account can refuse, so a tool is hidden by a deny that
 * names no account and is otherwise listed. The accounts of a module change
 * while the server runs and a tool is not registered again for that, so hiding
 * a tool "because it is denied on every account it has" would be wrong the
 * moment an account is added. A call has its account and is decided exactly.
 */
export function refusal(
  tool: ToolShape,
  origin: ToolOrigin,
  options: PermissionOptions,
  calling?: CallingAccount,
): Refusal | undefined {
  const connector = connectorPolicy(options.permissions, origin.moduleId);
  if (connector === "all") return { gate: "denied", reason: "unreadable" };
  if (connector !== undefined && denied(connector, tool, origin, calling)) return { gate: "denied", reason: "rule" };

  if (!tool.readOnly) {
    const open =
      calling === undefined
        ? matchingGrants(origin, options.allowWrites) !== "none" || grantedBy(connector, origin, undefined)
        : writeGrantedFor(origin, calling.slot, options.allowWrites, calling.boundPrimary, calling.legacyPrimary) ||
          grantedBy(connector, origin, calling.slot);
    if (!open) {
      if (calling !== undefined) return { gate: "writes", granted: "account" };
      const named = Array.isArray(options.allowWrites) && options.allowWrites.length > 0;
      return { gate: "writes", granted: named ? "other" : "nothing" };
    }
  }
  if (tool.thirdPartyData !== undefined && options.allowThirdPartyData !== true && !consented(tool, origin, options)) {
    return { gate: "third_party_data", returns: tool.thirdPartyData };
  }
  return undefined;
}

/** `all` when every tool of the connector is denied, the connector's rules otherwise, none when it has none. */
function connectorPolicy(policy: PermissionPolicy | undefined, moduleId: string): ConnectorPermissions | "all" | undefined {
  if (policy === undefined) return undefined;
  if (policy.denyAll) return "all";
  const connector = policy.connectors.get(moduleId);
  return connector?.unreadable === true ? "all" : connector;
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
