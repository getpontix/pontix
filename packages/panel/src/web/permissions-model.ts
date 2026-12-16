import type { PanelModule } from "./contract.js";

/**
 * What the permissions controls read from a connector, apart from markup.
 *
 * The server decides what a rule does; the page only chooses a scope, picks
 * the rule a button stands for, and finds it again in the list the server sent.
 */

/** The scope that means every account. Not an account name, so it cannot collide with one. */
export const ALL = "*";

/** The primary account as a rule stores it, which survives a rename. */
export const PRIMARY = "@primary";

export type PanelTool = PanelModule["tools"][number];
export type PanelPermissions = NonNullable<PanelModule["permissions"]>;
export type DenyRule = PanelPermissions["rules"][number]["rule"];

/** A change the page can ask for, before it is confirmed or sent. */
export type PermissionDialog =
  | { readonly kind: "allow"; readonly id: string; readonly tool: string; readonly account: string }
  | { readonly kind: "reopen"; readonly id: string; readonly rule: DenyRule; readonly tools: readonly string[] };

export interface PermissionUi {
  /** The account each connector's controls are about, by connector id; absent means all of them. */
  readonly scope: Record<string, string>;
  dialog: PermissionDialog | null;
}

export function emptyPermissionUi(): PermissionUi {
  return { scope: {}, dialog: null };
}

/** The adapter's own name for a tool, which is what a rule stores. */
export function bareName(moduleId: string, qualified: string): string {
  const prefix = `${moduleId}_`;
  return qualified.startsWith(prefix) ? qualified.slice(prefix.length) : qualified;
}

/** More than one account, so there is something to choose between. */
export function hasSeveralAccounts(module: PanelModule): boolean {
  return module.accounts.length > 1;
}

/** The scope in force: an account that no longer exists falls back to all. */
export function scopeOf(ui: PermissionUi, module: PanelModule): string {
  const chosen = ui.scope[module.id];
  return hasSeveralAccounts(module) && chosen !== undefined && module.accounts.some((account) => account.name === chosen) ? chosen : ALL;
}

/** An account as a rule stores it. */
export function storedAccount(module: PanelModule, name: string): string {
  return module.accounts.find((account) => account.name === name)?.primary === true ? PRIMARY : name;
}

/** A stored account as a person reads it: the primary by its name today. */
export function shownAccount(module: PanelModule, stored: string): string {
  return stored === PRIMARY ? (module.accounts.find((account) => account.primary)?.name ?? stored) : stored;
}

/**
 * The account a block applies to in this scope: none means every account.
 * With one account the scope is always all, so a block is the plain one.
 */
export function blockAccount(module: PanelModule, scope: string): string | undefined {
  return scope === ALL ? undefined : storedAccount(module, scope);
}

/**
 * The account a write grant is for in this scope: the one chosen, or the only
 * one there is. None when several are in play, because a grant is for one account.
 */
export function grantAccount(module: PanelModule, scope: string): string | undefined {
  if (scope !== ALL) return storedAccount(module, scope);
  return module.accounts.length === 1 ? storedAccount(module, module.accounts[0]?.name ?? "") : undefined;
}

export function sameRule(a: DenyRule, b: DenyRule): boolean {
  return a.access === b.access && a.tool === b.tool && a.account === b.account;
}

export function findRule(module: PanelModule, rule: DenyRule): PanelPermissions["rules"][number] | undefined {
  return module.permissions?.rules.find((candidate) => sameRule(candidate.rule, rule));
}

/** What a tool is like in a scope, put together from the per-account answers of the server. */
export interface ToolInScope {
  /** Blocked on every account in scope, on some, or none. */
  readonly blocked: "all" | "some" | "none";
  readonly blockedOn: readonly string[];
  /** Accounts in scope where a grant or the flag opens a write tool, whether or not it is blocked. */
  /** On a server that did not say what its --allow-writes opens, for an account in scope. */
  readonly flagUnknown: boolean;
  readonly openedOn: readonly { readonly account: string; readonly how: "grant" | "flag" }[];
  /** How many accounts the scope covers. */
  readonly covers: number;
  /** The server would run it on every account in scope. */
  readonly available: boolean;
  /** Positions (in the connector's rules) of the rules that block it in scope, each once. */
  readonly blockers: readonly number[];
}

export function toolInScope(tool: PanelTool, scope: string): ToolInScope {
  const access = (tool.access ?? []).filter((entry) => scope === ALL || entry.account === scope);
  const blockedOn = access.filter((entry) => entry.blocked).map((entry) => entry.account);
  return {
    blocked: blockedOn.length === 0 ? "none" : blockedOn.length === access.length ? "all" : "some",
    blockedOn,
    flagUnknown: access.some((entry) => entry.flagUnknown === true),
    openedOn: access.flatMap((entry) => (entry.opened === undefined ? [] : [{ account: entry.account, how: entry.opened }])),
    covers: access.length,
    available: access.length > 0 && access.every((entry) => entry.available),
    blockers: [...new Set(access.flatMap((entry) => entry.blockedBy ?? []))].sort((a, b) => a - b),
  };
}

/** The quick blocks, as the rule each one stands for. */
export const QUICK_BLOCKS = [
  { key: "write", rule: { access: "write" } },
  { key: "third_party", rule: { access: "third_party" } },
  { key: "read", rule: { access: "read" } },
] as const satisfies readonly { key: string; rule: DenyRule }[];
