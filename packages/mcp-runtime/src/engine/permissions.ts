import {
  LEGACY_ACCOUNT,
  PRIMARY_RULE_ACCOUNT,
  isAccountName,
  type ConnectorPermissions,
  type PermissionPolicy,
  type ThirdPartyConsent,
} from "@pontix/core";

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
  if (connector !== undefined && denies(connector, tool, origin, calling)) return { gate: "denied", reason: "rule" };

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

function denies(connector: ConnectorPermissions, tool: ToolShape, origin: ToolOrigin, calling: CallingAccount | undefined): boolean {
  return connector.deny.some((rule) => {
    // The name a client sees works too: a block that matched nothing because it
    // was written with the prefix would leave the tool open without a word.
    if (rule.tool !== undefined && rule.tool !== origin.toolName && rule.tool !== origin.qualifiedName) return false;
    if (rule.access === "read" && !tool.readOnly) return false;
    if (rule.access === "write" && tool.readOnly) return false;
    if (rule.access === "third_party" && tool.thirdPartyData === undefined) return false;
    // An account rule says nothing about a listing, where no account is known.
    if (rule.account === undefined) return true;
    if (calling === undefined) return false;
    // Wider than a grant on purpose: a hand-written deny naming the primary by
    // its name (or by `default`, where that alias means the primary) must not
    // silently match nothing. Wider is the safe side for a deny; only
    // `@primary` survives a rename.
    const namesPrimary = rule.account === calling.primaryName || (calling.legacyPrimary && rule.account === LEGACY_ACCOUNT);
    return onSlot(rule.account, calling.slot) || (calling.slot === "" && namesPrimary);
  });
}

/** Whether a panel grant opens this tool: for a given slot, or with none known, for any account. */
function grantedBy(connector: ConnectorPermissions | undefined, origin: ToolOrigin, slot: string | undefined): boolean {
  return (
    connector?.allowWrites.some((grant) => grant.tool === origin.toolName && (slot === undefined || onSlot(grant.account, slot))) ?? false
  );
}

/**
 * Whether a rule's account is this slot. `@primary` is the empty slot; any name
 * is a non-primary account of that name, never the primary that happens to be
 * called so now.
 */
function onSlot(account: string, slot: string): boolean {
  return account === PRIMARY_RULE_ACCOUNT ? slot === "" : slot !== "" && account === slot;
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

