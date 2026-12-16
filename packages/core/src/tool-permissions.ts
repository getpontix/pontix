import { LEGACY_ACCOUNT, isAccountName } from "./accounts.js";
import { MODULE_ID, type ThirdPartyConsent } from "./third-party-consent.js";

/**
 * What the operator allowed or blocked per connector, account and tool.
 *
 * The control panel writes it into `panel.json` under `permissions` and
 * `pontix serve` reads it, so both sides share this one type and this one
 * parser, as they do for third-party consent. It is deliberately not part of
 * `@pontix/core/adapter`: a connector must not be able to read the rules that
 * govern it.
 *
 * Rules are bound to account *slots*, not names: `@primary` is the primary
 * account whatever it is called today, and any other value names a non-primary
 * account. Renaming the primary therefore neither loses a rule nor moves it.
 */

/** The primary account's slot in a rule. Not a valid account name, so no account can collide with it. */
export const PRIMARY_RULE_ACCOUNT = "@primary";

export type AccessClass = "read" | "write" | "third_party";

/** Every field is optional and they combine with AND; a missing one means any. `{}` denies the connector. */
export interface DenyRule {
  readonly access?: AccessClass;
  /** The adapter's own tool name, not the qualified one a model sees. */
  readonly tool?: string;
  /** An account name, or `PRIMARY_RULE_ACCOUNT`. */
  readonly account?: string;
}

/** The owner's confirmation that one tool may write on one account. It never covers third-party consent. */
export interface WriteGrant {
  readonly tool: string;
  readonly account: string;
  readonly confirmedAt?: string;
}

export interface ConnectorPermissions {
  /** True when the entry could not be understood: the whole connector is denied, because its denies are unknown. */
  readonly unreadable: boolean;
  readonly deny: readonly DenyRule[];
  readonly allowWrites: readonly WriteGrant[];
}

export interface PermissionPolicy {
  /** True when `permissions` was not an object, or the file could not be read: nothing is served. */
  readonly denyAll: boolean;
  /** A map, not a record: a connector id such as `constructor` must not find a prototype member. */
  readonly connectors: ReadonlyMap<string, ConnectorPermissions>;
}

export interface PermissionProblem {
  /** Where in the file, e.g. `permissions.wallapop.deny[1]`. */
  readonly path: string;
  readonly reason: string;
}

export interface ParsedPermissions {
  readonly policy: PermissionPolicy;
  /** Everything that did not parse, with what it caused. Never carries a value from the file other than keys. */
  readonly problems: readonly PermissionProblem[];
}

/** No `permissions` key: today's behaviour exactly. */
export const NO_PERMISSIONS: PermissionPolicy = { denyAll: false, connectors: new Map() };

/** What a server uses when the file that holds the rules cannot be read: it cannot know the denies, so it serves nothing. */
export const DENY_EVERYTHING: PermissionPolicy = { denyAll: true, connectors: new Map() };

const ACCESS: readonly string[] = ["read", "write", "third_party"];
const DENY_KEYS = new Set(["access", "tool", "account"]);
const GRANT_KEYS = new Set(["tool", "account", "confirmedAt"]);

/**
 * The policy a `panel.json` `permissions` value holds, failing closed.
 *
 * - absent: no policy;
 * - not an object: every connector is denied;
 * - a connector entry that is not an object, has a key other than `deny` and
 *   `allowWrites`, or has a `deny` that does not parse:
 *   that whole connector is denied, because what it meant to block is unknown;
 * - an `allowWrites` entry that does not parse grants nothing.
 *
 * Whatever is dropped or widened is named in `problems`, for the log.
 */
export function parsePermissions(value: unknown): ParsedPermissions {
  if (value === undefined) return { policy: NO_PERMISSIONS, problems: [] };
  if (!isRecord(value)) {
    return {
      policy: DENY_EVERYTHING,
      problems: [{ path: "permissions", reason: "is not an object, so every connector is denied" }],
    };
  }

  const problems: PermissionProblem[] = [];
  const connectors = new Map<string, ConnectorPermissions>();
  for (const [id, entry] of Object.entries(value)) {
    const path = `permissions.${id}`;
    if (!MODULE_ID.test(id)) {
      problems.push({ path, reason: "is not a connector id, so it matches nothing" });
      continue;
    }
    connectors.set(id, parseConnector(entry, path, problems));
  }
  return { policy: { denyAll: false, connectors }, problems };
}

const UNREADABLE_CONNECTOR: ConnectorPermissions = { unreadable: true, deny: [], allowWrites: [] };

function parseConnector(entry: unknown, path: string, problems: PermissionProblem[]): ConnectorPermissions {
  if (!isRecord(entry)) {
    problems.push({ path, reason: "is not an object, so the whole connector is denied" });
    return UNREADABLE_CONNECTOR;
  }
  // An unknown key is most likely a typo of `deny` (`denny`), and ignoring it
  // would silently drop a block the operator wrote, so it denies the connector.
  for (const key of Object.keys(entry)) {
    if (key !== "deny" && key !== "allowWrites") {
      problems.push({ path: `${path}.${key}`, reason: "is not a known key, so the whole connector is denied" });
      return UNREADABLE_CONNECTOR;
    }
  }

  const deny: DenyRule[] = [];
  const rawDeny = entry["deny"];
  if (rawDeny !== undefined) {
    if (!Array.isArray(rawDeny)) {
      problems.push({ path: `${path}.deny`, reason: "is not a list, so the whole connector is denied" });
      return UNREADABLE_CONNECTOR;
    }
    for (const [index, rule] of rawDeny.entries()) {
      const parsed = parseDeny(rule);
      if (typeof parsed === "string") {
        problems.push({ path: `${path}.deny[${index}]`, reason: `${parsed}, so the whole connector is denied` });
        return UNREADABLE_CONNECTOR;
      }
      deny.push(parsed);
    }
  }

  const allowWrites: WriteGrant[] = [];
  const rawGrants = entry["allowWrites"];
  if (rawGrants !== undefined) {
    if (!Array.isArray(rawGrants)) {
      problems.push({ path: `${path}.allowWrites`, reason: "is not a list and grants nothing" });
    } else {
      for (const [index, grant] of rawGrants.entries()) {
        const parsed = parseGrant(grant);
        if (typeof parsed === "string") problems.push({ path: `${path}.allowWrites[${index}]`, reason: `${parsed} and grants nothing` });
        else allowWrites.push(parsed);
      }
    }
  }
  return { unreadable: false, deny, allowWrites };
}

/** The rule, or why it does not parse. An unknown key counts: ignoring it would silently change what the rule means. */
function parseDeny(rule: unknown): DenyRule | string {
  if (!isRecord(rule)) return "is not an object";
  if (Object.keys(rule).some((key) => !DENY_KEYS.has(key))) return "has a key that is not access, tool or account";
  const { access, tool, account } = rule;
  if (access !== undefined && !(typeof access === "string" && ACCESS.includes(access))) return "has an access that is not read, write or third_party";
  if (tool !== undefined && !isName(tool)) return "has a tool that is not a name";
  if (account !== undefined && !isRuleAccount(account)) return "has an account that is not an account name or @primary";
  return {
    ...(access === undefined ? {} : { access: access as AccessClass }),
    ...(tool === undefined ? {} : { tool: tool as string }),
    ...(account === undefined ? {} : { account: account as string }),
  };
}

function parseGrant(grant: unknown): WriteGrant | string {
  if (!isRecord(grant)) return "is not an object";
  // Not a narrowing, so no safety reason, but a typo (`acount`) is better told
  // than half read: an entry that is not exactly understood grants nothing.
  if (Object.keys(grant).some((key) => !GRANT_KEYS.has(key))) return "has a key that is not tool, account or confirmedAt";
  const { tool, account, confirmedAt } = grant;
  if (!isName(tool)) return "has no tool";
  if (!isRuleAccount(account)) return "has no account that is an account name or @primary";
  if (confirmedAt !== undefined && typeof confirmedAt !== "string") return "has a confirmedAt that is not text";
  return { tool, account, ...(confirmedAt === undefined ? {} : { confirmedAt }) };
}

/**
 * A stable text for a policy, so a watcher can tell whether the one it reads now
 * is the one being served. Rule order is kept: it is what the file says.
 */
export function permissionsKey(policy: PermissionPolicy): string {
  if (policy.denyAll) return "deny-all";
  return JSON.stringify(
    [...policy.connectors].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/**
 * `permissions` with an account's write grants removed, for when the account is
 * removed: a later account with the same name must not inherit them. Denies stay.
 *
 * Works on the raw value so that nothing it cannot parse is rewritten; the same
 * value comes back (same reference) when there was nothing to drop.
 * `PRIMARY_RULE_ACCOUNT` names the primary.
 */
export function dropAccountGrants(raw: unknown, moduleId: string, account: string): unknown {
  if (!isRecord(raw) || !Object.hasOwn(raw, moduleId)) return raw;
  const entry = raw[moduleId];
  if (!isRecord(entry) || !Array.isArray(entry["allowWrites"])) return raw;
  const kept = entry["allowWrites"].filter((grant) => !(isRecord(grant) && grant["account"] === account));
  if (kept.length === entry["allowWrites"].length) return raw;

  const { allowWrites: _dropped, ...others } = entry;
  const next = kept.length === 0 ? others : { ...others, allowWrites: kept };
  const result: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(raw)) {
    // An entry left with nothing in it is dropped, so the file does not collect
    // empty connector objects; an empty one means nothing, it does not deny.
    if (id === moduleId) {
      if (Object.keys(next).length > 0) Object.defineProperty(result, id, { value: next, enumerable: true, writable: true, configurable: true });
    } else {
      Object.defineProperty(result, id, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return Object.keys(result).length === 0 ? undefined : result;
}

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";
const isRuleAccount = (value: unknown): value is string =>
  typeof value === "string" && (value === PRIMARY_RULE_ACCOUNT || isAccountName(value));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/*
 * The matching of rules against a tool and an account, written once.
 *
 * `pontix serve` decides a call with these and the control panel shows what the
 * rules do with them, so what the panel says is what the server does. The order
 * of the decision (a deny, then writes, then consent) stays in the engine; what
 * lives here is only whether one rule, grant or flag entry applies.
 */

/** What a rule looks at in a tool. */
export interface ToolFacts {
  readonly readOnly: boolean;
  readonly thirdPartyData?: readonly string[] | undefined;
}

/** Where a tool lives: the names a rule or a grant may use for it. */
export interface ToolNames {
  readonly moduleId: string;
  /** The name a client sees, `<moduleId>_<tool>`. */
  readonly qualifiedName: string;
  /** The adapter's own name for the tool. */
  readonly toolName: string;
}

/**
 * The account a call runs on. The slot is what rules are bound to: the empty
 * string is the primary account whatever it is called, any other value is a
 * non-primary account's name.
 */
export interface RuleAccount {
  readonly slot: string;
  /** What the primary is called now. A deny written with it still reaches the primary. */
  readonly primaryName: string;
  /** Whether `default` meant the primary when the server started. */
  readonly legacyPrimary: boolean;
}

/**
 * Whether a rule's account is this slot. `@primary` is the empty slot; any name
 * is a non-primary account of that name, never the primary that happens to be
 * called so now.
 */
export function onSlot(account: string, slot: string): boolean {
  return account === PRIMARY_RULE_ACCOUNT ? slot === "" : slot !== "" && account === slot;
}

/** Whether a deny's `tool` is this tool: its own name, or the prefixed one a client sees. */
export function denyNamesTool(tool: string, names: ToolNames): boolean {
  return tool === names.toolName || tool === names.qualifiedName;
}

/** Whether a grant's `tool` is this tool. Only its own name: a grant is the strict one. */
export function grantNamesTool(tool: string, names: ToolNames): boolean {
  return tool === names.toolName;
}

/**
 * Whether one deny rule applies to this tool. `calling` is absent when listing,
 * because no account is known yet: an account rule then says nothing.
 */
export function denyMatches(rule: DenyRule, tool: ToolFacts, names: ToolNames, calling: RuleAccount | undefined): boolean {
  // The name a client sees works too: a block that matched nothing because it
  // was written with the prefix would leave the tool open without a word.
  if (rule.tool !== undefined && !denyNamesTool(rule.tool, names)) return false;
  if (rule.access === "read" && !tool.readOnly) return false;
  if (rule.access === "write" && tool.readOnly) return false;
  if (rule.access === "third_party" && tool.thirdPartyData === undefined) return false;
  if (rule.account === undefined) return true;
  if (calling === undefined) return false;
  // Wider than a grant on purpose: a hand-written deny naming the primary by
  // its name (or by `default`, where that alias means the primary) must not
  // silently match nothing. Wider is the safe side for a deny; only
  // `@primary` survives a rename.
  const namesPrimary = rule.account === calling.primaryName || (calling.legacyPrimary && rule.account === LEGACY_ACCOUNT);
  return onSlot(rule.account, calling.slot) || (calling.slot === "" && namesPrimary);
}

/** Whether any deny rule of the connector applies. */
export function denied(connector: ConnectorPermissions, tool: ToolFacts, names: ToolNames, calling: RuleAccount | undefined): boolean {
  return connector.deny.some((rule) => denyMatches(rule, tool, names, calling));
}

/** Whether a panel grant opens this tool: for a given slot, or with none known, for any account. */
export function grantedBy(connector: ConnectorPermissions | undefined, names: ToolNames, slot: string | undefined): boolean {
  return (
    connector?.allowWrites.some((grant) => grantNamesTool(grant.tool, names) && (slot === undefined || onSlot(grant.account, slot))) ?? false
  );
}

/**
 * Whether the third-party-data gate lets this tool through: it returns nothing
 * of the kind, or the server allows it all (`allowThirdPartyData`), or every kind
 * the tool declares now is among those the operator agreed to for it.
 */
export function thirdPartyOpen(
  tool: ToolFacts,
  names: ToolNames,
  allowAll: boolean | undefined,
  consent: ThirdPartyConsent | undefined,
): boolean {
  if (tool.thirdPartyData === undefined || allowAll === true) return true;
  const kinds = consent?.[names.moduleId]?.[names.toolName];
  return kinds !== undefined && tool.thirdPartyData.every((kind) => kinds.includes(kind));
}

/** What the server's `--allow-writes` holds, as the runtime takes it. */
export type AllowWritesFlag = boolean | readonly string[] | undefined;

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

/** `all` for every account, otherwise the accounts the matching grants name. */
export function matchingGrants(names: ToolNames, allowWrites: AllowWritesFlag): "all" | "none" | string[] {
  if (allowWrites === true) return "all";
  if (allowWrites === undefined || allowWrites === false) return "none";
  const accounts: string[] = [];
  let any = false;
  for (const grant of allowWrites) {
    const parsed = parseWriteGrant(grant);
    // Exact match on either name. A prefix would let `mercadona_add` open
    // whatever tool happens to start with it, and that is how a grant ends up
    // wider than what was typed.
    if (parsed === undefined || (parsed.target !== names.moduleId && parsed.target !== names.qualifiedName)) continue;
    if (parsed.account === undefined) return "all";
    any = true;
    accounts.push(parsed.account);
  }
  return any ? accounts : "none";
}

/**
 * Whether this account may use a write tool the registration already let in.
 *
 * Registration asks only whether any grant matches the tool; this asks about
 * the account the call is for, which is only known at call time.
 */
export function writeGrantedFor(
  names: ToolNames,
  /** The account slot the call runs on: the empty string is the primary account. */
  slot: string,
  allowWrites: AllowWritesFlag,
  /** What the primary was called when the server started, which is what a grant's name meant. */
  boundPrimary: string,
  /** Whether `default` meant the primary when the server started, as it did before the primary was `principal`. */
  legacyPrimary = false,
): boolean {
  const matched = matchingGrants(names, allowWrites);
  if (matched === "all") return true;
  if (matched === "none") return false;
  // Grants are bound to slots, not to names: `wallapop:maria` meant the slot
  // that was called maria when the server started. Naming the primary `maria`
  // later makes the primary a different thing called maria, not that slot.
  return matched.some((name) => (name === boundPrimary || (legacyPrimary && name === LEGACY_ACCOUNT) ? "" : name) === slot);
}
