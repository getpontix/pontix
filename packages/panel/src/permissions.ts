import {
  LEGACY_ACCOUNT,
  canonicalAccount,
  denyNamesTool,
  grantNamesTool,
  grantedBy,
  denyMatches,
  parsePermissions,
  thirdPartyOpen,
  writeGrantedFor,
  type ThirdPartyConsent,
  type AllowWritesFlag,
  type ConnectorPermissions,
  type DenyRule,
  type ToolNames,
} from "@pontix/core";
import { bareToolName } from "./config.js";

/** What the panel shows of one tool on one account. */
export interface AccountAccess {
  readonly account: string;
  /** A rule blocks it here, or the connector's rules cannot be read and it is blocked for that. */
  readonly blocked: boolean;
  /**
   * A write tool that something opens here, whether or not a rule blocks it:
   * `flag` is the server's `--allow-writes` (not undoable from the panel),
   * `grant` is a confirmation given in the panel.
   */
  readonly opened?: "grant" | "flag";
  /**
   * A write tool nothing known opens, on a server that did not say what its
   * `--allow-writes` opens: the flag may be opening it, so it is not shown as off.
   */
  readonly flagUnknown?: true;
  /**
   * The engine would run this tool for this account: not blocked, the write gate
   * open when it writes, and the third-party gate open when it returns other
   * people's data. The three gates, so a page never says "available" for a tool
   * that one of them keeps off.
   */
  readonly available: boolean;
  /** Which of the connector's rules (by position in `rules`) block it here. Absent when none does. */
  readonly blockedBy?: readonly number[];
}

/** A hand-written or panel-written deny, with what taking it away would let through. */
export interface PanelRule {
  readonly rule: DenyRule;
  /** Write tools (the adapter's own names) that removing the rule would let the AI run again because a grant or the flag opens them. */
  readonly reopens: readonly string[];
  /** The rule names a tool this connector does not have, so it matches nothing. */
  readonly matchesNoTool?: true;
}

export interface PanelGrant {
  readonly tool: string;
  readonly account: string;
  readonly confirmedAt?: string;
  /** The grant names a tool this connector does not have, so it opens nothing. */
  readonly matchesNoTool?: true;
}

/**
 * `ok`: the rules can be shown and changed. `unreadable`: they cannot be parsed,
 * so the connector is blocked until the file is fixed. `locked`: they parse, but
 * a list in them has a shape the panel cannot add to without replacing it.
 */
export type PermissionsState = "ok" | "unreadable" | "locked";

export interface PanelPermissions {
  readonly state: PermissionsState;
  readonly rules: readonly PanelRule[];
  readonly grants: readonly PanelGrant[];
}

export interface PermissionInput {
  readonly moduleId: string;
  readonly tools: readonly { readonly name: string; readonly readOnly: boolean; readonly thirdPartyData?: readonly string[] }[];
  readonly accounts: readonly { readonly name: string; readonly primary: boolean }[];
  /** `permissions` from the file, as it is. */
  readonly raw: unknown;
  readonly allowWrites: AllowWritesFlag;
  /** A running server did not report `allowWrites` (an older one, or a value the panel cannot read). */
  readonly allowWritesUnknown?: boolean | undefined;
  /**
   * What the engine binds `--allow-writes` and `default` to, as the server
   * reported it. Absent from an older server: the current primary's name is used.
   */
  readonly writeBinding?: { readonly primary: string; readonly legacyDefault: boolean } | undefined;
  /** The server runs with `--allow-third-party-data`. */
  readonly allowThirdPartyData?: boolean | undefined;
  /** What the operator agreed to for tools that return other people's data. */
  readonly consent?: ThirdPartyConsent | undefined;
}

export interface PermissionView {
  readonly permissions: PanelPermissions;
  /** By the tool's name as `inspect` reports it. */
  readonly access: ReadonlyMap<string, readonly AccountAccess[]>;
}

const STATE_OF_NOTHING: ConnectorPermissions = { unreadable: false, deny: [], allowWrites: [] };

/**
 * What the rules do, per tool and account, read with the same matching the
 * server uses (core's `denied`, `grantedBy`, `writeGrantedFor`). The order of the
 * server's decision is not repeated: a block and an opening are reported
 * separately and the page puts them together.
 */
export function permissionView(input: PermissionInput): PermissionView {
  const { policy } = parsePermissions(input.raw);
  const connector = policy.connectors.get(input.moduleId);
  const unreadable = policy.denyAll || connector?.unreadable === true;
  const rules = unreadable ? STATE_OF_NOTHING : (connector ?? STATE_OF_NOTHING);
  const entry = isRecord(input.raw) && Object.hasOwn(input.raw, input.moduleId) ? input.raw[input.moduleId] : undefined;
  const locked = !unreadable && isRecord(entry) && entry["allowWrites"] !== undefined && !Array.isArray(entry["allowWrites"]);

  const primary = input.accounts.find((account) => account.primary)?.name ?? "";
  const others = input.accounts.filter((account) => !account.primary).map((account) => account.name);
  // As the server decides it at start: `default` meant the primary unless a real account had that name.
  // The server reports what it bound at start; without a report, the current names stand in for it.
  const legacyPrimary = input.writeBinding?.legacyDefault ?? canonicalAccount(LEGACY_ACCOUNT, primary, others) === primary;
  const boundPrimary = input.writeBinding?.primary ?? primary;
  const named = (tool: PermissionInput["tools"][number]): ToolNames => ({
    moduleId: input.moduleId,
    qualifiedName: tool.name,
    toolName: bareToolName(input.moduleId, tool.name),
  });

  const accessFor = (
    tool: PermissionInput["tools"][number],
    account: PermissionInput["accounts"][number],
    deny: ConnectorPermissions,
  ): AccountAccess => {
    const names = named(tool);
    const slot = account.primary ? "" : account.name;
    const calling = { slot, primaryName: primary, legacyPrimary };
    const blockedBy = deny.deny.flatMap((rule, index) => (denyMatches(rule, tool, names, calling) ? [index] : []));
    const blocked = unreadable || blockedBy.length > 0;
    const flag = !tool.readOnly && writeGrantedFor(names, slot, input.allowWrites, boundPrimary, legacyPrimary);
    const grant = !tool.readOnly && grantedBy(rules, names, slot);
    const open = tool.readOnly || flag || grant;
    const unknown = input.allowWritesUnknown === true && !tool.readOnly && !flag && !grant;
    return {
      account: account.name,
      blocked,
      ...(flag ? { opened: "flag" as const } : grant ? { opened: "grant" as const } : {}),
      ...(unknown ? { flagUnknown: true as const } : {}),
      available: !blocked && open && thirdPartyOpen(tool, names, input.allowThirdPartyData, input.consent),
      ...(blockedBy.length === 0 ? {} : { blockedBy }),
    };
  };

  const access = new Map<string, readonly AccountAccess[]>();
  for (const tool of input.tools) access.set(tool.name, input.accounts.map((account) => accessFor(tool, account, rules)));

  const panelRules: PanelRule[] = rules.deny.map((rule, index) => {
    const without: ConnectorPermissions = { ...rules, deny: rules.deny.filter((_, at) => at !== index) };
    const reopens = input.tools
      .filter((tool) => !tool.readOnly)
      .filter((tool) =>
        input.accounts.some((account) => {
          const before = accessFor(tool, account, rules);
          const after = accessFor(tool, account, without);
          return before.blocked && !after.blocked && (after.opened !== undefined || after.flagUnknown === true);
        }),
      )
      .map((tool) => named(tool).toolName);
    const missing = rule.tool !== undefined && !input.tools.some((tool) => denyNamesTool(rule.tool as string, named(tool)));
    return { rule, reopens, ...(missing ? { matchesNoTool: true as const } : {}) };
  });

  return {
    permissions: {
      state: unreadable ? "unreadable" : locked ? "locked" : "ok",
      rules: panelRules,
      grants: rules.allowWrites.map((grant) => ({
        tool: grant.tool,
        account: grant.account,
        ...(grant.confirmedAt === undefined ? {} : { confirmedAt: grant.confirmedAt }),
        ...(input.tools.some((tool) => grantNamesTool(grant.tool, named(tool))) ? {} : { matchesNoTool: true as const }),
      })),
    },
    access,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
